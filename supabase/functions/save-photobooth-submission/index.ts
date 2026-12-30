
// @ts-ignore: Supabase Edge Functions resolve this URL in the Deno runtime.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

declare const Deno: {
  env: {
    get(name: string): string | undefined
  }
  serve(handler: (request: Request) => Response | Promise<Response>): void
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-n8n-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const PHOTO_BUCKET = 'ringo-photos'
const SESSION_TABLE = 'photobooth_sessions'
const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_MULTIPART_BYTES = MAX_FILE_BYTES + 128 * 1024
const MAX_JSON_BYTES = 32 * 1024
const ALLOWED_FRAMES = ['washi', 'sakura', 'sumi', 'akane']
const SOURCE_ASSETS = ['source-1', 'source-2', 'source-3', 'source-4']
const JPEG_START = [0xff, 0xd8]
const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

type JsonRecord = Record<string, unknown>

const jsonResponse = (body: JsonRecord, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'The request could not be processed.'

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isSessionId = (value: string) => SESSION_ID_PATTERN.test(value)

const photoPathsFor = (submissionId: string) =>
  SOURCE_ASSETS.map(asset => `submissions/${submissionId}/${asset}.jpg`)

const finalPhotoPathFor = (submissionId: string) =>
  `submissions/${submissionId}/final.jpg`

async function readBoundedBody(request: Request, maximumBytes: number) {
  const reader = request.body?.getReader()
  if (!reader) return new Uint8Array()

  const chunks: Uint8Array[] = []
  let totalBytes = 0

  while (true) {
    const { done, value } = await reader.read()
    if (done) break

    totalBytes += value.byteLength

    if (totalBytes > maximumBytes) {
      try {
        await reader.cancel()
      } catch (error) {
        console.error('Unable to cancel an oversized submission body:', errorMessage(error))
      }

      throw new RangeError('The request is too large.')
    }

    chunks.push(value)
  }

  const body = new Uint8Array(totalBytes)
  let offset = 0

  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }

  return body
}

async function parseMultipart(request: Request) {
  const contentLength = Number(request.headers.get('content-length') || 0)

  if (contentLength > MAX_MULTIPART_BYTES) {
    throw new RangeError('Each photo must be 5 MB or smaller.')
  }

  const requestBody = await readBoundedBody(request, MAX_MULTIPART_BYTES)

  const boundedRequest = new Request(request.url, {
    method: 'POST',
    headers: request.headers,
    body: requestBody,
  })

  return boundedRequest.formData()
}

async function parseJson(request: Request) {
  const contentLength = Number(request.headers.get('content-length') || 0)

  if (contentLength > MAX_JSON_BYTES) {
    throw new RangeError('The form data is too large.')
  }

  const requestBody = await readBoundedBody(request, MAX_JSON_BYTES)
  const text = new TextDecoder().decode(requestBody)
  const value: unknown = JSON.parse(text)

  if (!isRecord(value)) throw new Error('The form data format is invalid.')

  return value
}

const formValue = (form: FormData, key: string) => {
  const value = form.get(key)
  return typeof value === 'string' ? value.trim() : ''
}

const jpegSignatureIsValid = (bytes: Uint8Array) =>
  bytes.length >= 4 &&
  bytes[0] === JPEG_START[0] &&
  bytes[1] === JPEG_START[1] &&
  bytes[bytes.length - 2] === 0xff &&
  bytes[bytes.length - 1] === 0xd9

const isValidEmail = (value: string) =>
  value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

async function removeSubmissionFiles(
  supabase: ReturnType<typeof createClient>,
  submissionId: string,
) {
  const paths = [...photoPathsFor(submissionId), finalPhotoPathFor(submissionId)]

  const { error } = await supabase.storage.from(PHOTO_BUCKET).remove(paths)

  if (error) throw error
}

async function triggerN8nDelivery({
  supabase,
  submissionId,
  recordId,
  sessionCode,
  fullName,
  email,
  telegramUsername,
  message,
  frame,
  finalPhotoPath,
}: {
  supabase: ReturnType<typeof createClient>
  submissionId: string
  recordId: string
  sessionCode: string
  fullName: string
  email: string
  telegramUsername: string
  message: string
  frame: string
  finalPhotoPath: string
}) {
  const webhookUrl = Deno.env.get('N8N_WEBHOOK_URL')?.trim()

  if (!webhookUrl) {
    await supabase
      .from(SESSION_TABLE)
      .update({
        delivery_status: 'not_configured',
        email_delivery_status: 'not_configured',
        email_delivery_error: 'N8N_WEBHOOK_URL is not configured.',
      })
      .eq('id', recordId)

    return { triggered: false, status: 'not_configured' }
  }

  const { data: finalPhoto, error: downloadError } = await supabase.storage
    .from(PHOTO_BUCKET)
    .download(finalPhotoPath)

  if (downloadError || !finalPhoto) {
    await supabase
      .from(SESSION_TABLE)
      .update({
        delivery_status: 'failed',
        email_delivery_status: 'failed',
        email_delivery_error: 'Could not read the final photo for Gmail delivery.',
      })
      .eq('id', recordId)

    return { triggered: false, status: 'failed' }
  }

  const payload = new FormData()
  payload.set('submissionId', submissionId)
  payload.set('recordId', recordId)
  payload.set('session_code', sessionCode)
  payload.set('fullName', fullName)
  payload.set('email', email)
  payload.set('telegramUsername', telegramUsername)
  payload.set('message', message)
  payload.set('frame', frame)
  payload.set('services', JSON.stringify(['gmail']))
  payload.set('consent', 'true')
  payload.set('finalPhoto', finalPhoto, 'ringo-photo-strip.jpg')

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'ngrok-skip-browser-warning': 'true' },
      body: payload,
    })

    const responseBody = await response.text()
    const status = response.ok ? 'queued' : 'failed'

    await supabase
      .from(SESSION_TABLE)
      .update({
        delivery_status: status,
        email_delivery_status: status,
        email_delivery_error: response.ok
          ? null
          : `n8n webhook rejected delivery (${response.status}). ${responseBody.slice(0, 500)}`,
        n8n_triggered_at: new Date().toISOString(),
        n8n_response_status: response.status,
      })
      .eq('id', recordId)

    return { triggered: response.ok, status, httpStatus: response.status }
  } catch (error) {
    await supabase
      .from(SESSION_TABLE)
      .update({
        delivery_status: 'failed',
        email_delivery_status: 'failed',
        email_delivery_error: errorMessage(error),
        n8n_triggered_at: new Date().toISOString(),
      })
      .eq('id', recordId)

    console.error('n8n webhook trigger failed:', errorMessage(error))
    return { triggered: false, status: 'failed' }
  }
}

async function handleDeliveryStatus(
  body: JsonRecord,
  request: Request,
  supabase: ReturnType<typeof createClient>,
) {
  const deliverySecret = Deno.env.get('N8N_DELIVERY_SECRET')?.trim()
  const providedSecret = request.headers.get('x-n8n-secret')?.trim()

  if (!deliverySecret || providedSecret !== deliverySecret) {
    return jsonResponse({ error: 'Invalid n8n delivery secret.' }, 401)
  }

  const submissionId = typeof body.submissionId === 'string' ? body.submissionId : ''
  const status = typeof body.status === 'string' ? body.status : ''
  const error = typeof body.error === 'string' ? body.error.slice(0, 1000) : null

  if (!isSessionId(submissionId)) {
    return jsonResponse({ error: 'The session ID is invalid.' }, 400)
  }

  if (!['pending', 'queued', 'delivered', 'failed'].includes(status)) {
    return jsonResponse({ error: 'The delivery status is invalid.' }, 400)
  }

  const { error: updateError } = await supabase
    .from(SESSION_TABLE)
    .update({
      delivery_status: status,
      email_delivery_status: status,
      email_delivery_error: status === 'failed' ? error : null,
      email_delivered_at: status === 'delivered' ? new Date().toISOString() : null,
    })
    .eq('final_photo_path', finalPhotoPathFor(submissionId))

  if (updateError) {
    console.error('Unable to update n8n delivery status:', updateError.message)
    return jsonResponse({ error: 'The delivery status could not be saved.' }, 500)
  }

  return jsonResponse({ success: true })
}

async function handleUpload(
  form: FormData,
  supabase: ReturnType<typeof createClient>,
) {
  const submissionId = formValue(form, 'submissionId')
  const asset = formValue(form, 'asset')
  const photo = form.get('photo')

  if (!isSessionId(submissionId)) {
    return jsonResponse({ error: 'The session ID is invalid.' }, 400)
  }

  if (![...SOURCE_ASSETS, 'final'].includes(asset)) {
    return jsonResponse({ error: 'The photo type is invalid.' }, 400)
  }

  if (
    !(photo instanceof File) ||
    photo.type !== 'image/jpeg' ||
    photo.size === 0 ||
    photo.size > MAX_FILE_BYTES
  ) {
    return jsonResponse({ error: 'Each photo must be a JPEG no larger than 5 MB.' }, 400)
  }

  const { data: existingSubmission, error: lookupError } = await supabase
    .from(SESSION_TABLE)
    .select('id')
    .eq('final_photo_path', finalPhotoPathFor(submissionId))
    .limit(1)
    .maybeSingle()

  if (lookupError) {
    console.error('Unable to check for an existing photobooth submission:', lookupError.message)
    return jsonResponse({ error: 'The session data could not be checked.' }, 500)
  }

  if (existingSubmission) {
    return jsonResponse({ success: true, alreadySaved: true })
  }

  const photoBytes = new Uint8Array(await photo.arrayBuffer())

  if (!jpegSignatureIsValid(photoBytes)) {
    return jsonResponse({ error: 'The file content is not a valid JPEG.' }, 400)
  }

  const objectName = asset === 'final' ? 'final.jpg' : `${asset}.jpg`
  const path = `submissions/${submissionId}/${objectName}`

  const { error } = await supabase.storage.from(PHOTO_BUCKET).upload(path, photoBytes, {
    contentType: 'image/jpeg',
    cacheControl: '3600',
    upsert: true,
  })

  if (error) {
    console.error('Photobooth image upload failed:', error.message)
    return jsonResponse({ error: 'The photo could not be saved to Supabase Storage.' }, 500)
  }

  return jsonResponse({ success: true })
}

async function handleFinalize(
  body: JsonRecord,
  supabase: ReturnType<typeof createClient>,
) {
  const submissionId = typeof body.submissionId === 'string' ? body.submissionId : ''
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : ''
  const email = typeof body.email === 'string' ? body.email.trim() : ''
  const telegramUsername = typeof body.telegramUsername === 'string'
    ? body.telegramUsername.trim()
    : ''
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  const frame = typeof body.frame === 'string' ? body.frame : ''

  if (!isSessionId(submissionId)) {
    return jsonResponse({ error: 'The session ID is invalid.' }, 400)
  }

  if (fullName.length < 2 || fullName.length > 100 || /[\u0000-\u001f\u007f]/.test(fullName)) {
    return jsonResponse({ error: 'Your name must be between 2 and 100 characters.' }, 400)
  }

  if (!isValidEmail(email)) {
    return jsonResponse({ error: 'The email address is invalid.' }, 400)
  }

  if (
    telegramUsername.length > 33 ||
    (telegramUsername && !/^@?[A-Za-z0-9_]{5,32}$/.test(telegramUsername))
  ) {
    return jsonResponse({ error: 'The Telegram username is invalid.' }, 400)
  }

  if (message.length > 500) {
    return jsonResponse({ error: 'The message cannot exceed 500 characters.' }, 400)
  }

  if (!ALLOWED_FRAMES.includes(frame)) {
    return jsonResponse({ error: 'The selected frame is invalid.' }, 400)
  }

  if (body.consent !== true) {
    return jsonResponse({ error: 'You must consent to photo storage.' }, 400)
  }

  const folder = `submissions/${submissionId}`
  const expectedFiles = [...SOURCE_ASSETS.map(asset => `${asset}.jpg`), 'final.jpg']

  const { data: uploadedFiles, error: listError } = await supabase.storage
    .from(PHOTO_BUCKET)
    .list(folder, { limit: 10 })

  if (listError) {
    console.error('Unable to verify uploaded photobooth files:', listError.message)
    return jsonResponse({ error: 'The photos could not be verified in Supabase Storage.' }, 500)
  }

  if (!expectedFiles.every(name => uploadedFiles?.some((file: { name: string }) => file.name === name))) {
    return jsonResponse({
      error: 'All source photos and the final photo must be uploaded first.',
    }, 400)
  }

  const photoPaths = photoPathsFor(submissionId)
  const finalPhotoPath = finalPhotoPathFor(submissionId)
  const sessionCode = `RINGO-${submissionId.slice(0, 8).toUpperCase()}`

  const { data: existingSubmission, error: lookupError } = await supabase
    .from(SESSION_TABLE)
    .select('id')
    .eq('final_photo_path', finalPhotoPath)
    .limit(1)
    .maybeSingle()

  if (lookupError) {
    console.error('Unable to check for an existing photobooth submission:', lookupError.message)
    return jsonResponse({ error: 'The session data could not be checked.' }, 500)
  }

  if (existingSubmission) {
    return jsonResponse({
      success: true,
      submissionId,
      recordId: existingSubmission.id,
      alreadySaved: true,
    })
  }

  const { data: submission, error: insertError } = await supabase
    .from(SESSION_TABLE)
    .insert({
      session_code: sessionCode,
      frame_id: frame,
      photo_count: photoPaths.length,
      final_photo_url: finalPhotoPath,
      customer_email: email,
      full_name: fullName,
      telegram_username: telegramUsername || null,
      message: message || null,
      consent: true,
      photo_paths: photoPaths,
      final_photo_path: finalPhotoPath,
      deliver_status: 'pending',
      delivery_status: 'pending',
    })
    .select('id')
    .single()

  if (insertError) {
    console.error('Unable to save photobooth session:', insertError.message)

    const { data: existingAfterError, error: verifyError } = await supabase
      .from(SESSION_TABLE)
      .select('id')
      .eq('final_photo_path', finalPhotoPath)
      .limit(1)
      .maybeSingle()

    if (!verifyError && existingAfterError) {
      return jsonResponse({
        success: true,
        submissionId,
        recordId: existingAfterError.id,
        alreadySaved: true,
      })
    }

    if (!verifyError) {
      try {
        await removeSubmissionFiles(supabase, submissionId)
      } catch (cleanupError) {
        console.error(
          'Unable to clean up an incomplete photobooth submission:',
          errorMessage(cleanupError),
        )
      }
    }

    return jsonResponse({
      error: 'The submission details could not be saved to Supabase. Please try again.',
    }, 500)
  }

  const delivery = await triggerN8nDelivery({
    supabase,
    submissionId,
    recordId: submission.id,
    sessionCode,
    fullName,
    email,
    telegramUsername,
    message,
    frame,
    finalPhotoPath,
  })

  return jsonResponse({
    success: true,
    submissionId,
    recordId: submission.id,
    alreadySaved: false,
    delivery,
  })
}

async function handleCleanup(
  submissionId: string,
  supabase: ReturnType<typeof createClient>,
) {
  if (!isSessionId(submissionId)) {
    return jsonResponse({ error: 'The session ID is invalid.' }, 400)
  }

  const { data: existingSubmission, error: lookupError } = await supabase
    .from(SESSION_TABLE)
    .select('id')
    .eq('final_photo_path', finalPhotoPathFor(submissionId))
    .limit(1)
    .maybeSingle()

  if (lookupError) {
    console.error('Unable to check a photobooth submission before cleanup:', lookupError.message)
    return jsonResponse({ error: 'The session data could not be checked.' }, 500)
  }

  if (existingSubmission) {
    return jsonResponse({ success: true, alreadySaved: true })
  }

  try {
    await removeSubmissionFiles(supabase, submissionId)
  } catch (error) {
    console.error(
      'Unable to clean up an incomplete photobooth submission:',
      errorMessage(error),
    )
    return jsonResponse({ error: 'Incomplete uploaded files could not be cleaned up.' }, 500)
  }

  return jsonResponse({ success: true })
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405)
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

  if (!supabaseUrl || !serviceRoleKey) {
    console.error('Supabase service credentials are not available to the Edge Function.')
    return jsonResponse({ error: 'The Supabase backend is not configured.' }, 500)
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  const contentType = request.headers.get('content-type') || ''

  try {
    if (contentType.includes('multipart/form-data')) {
      const form = await parseMultipart(request)

      if (formValue(form, 'action') !== 'upload') {
        return jsonResponse({ error: 'The upload action is invalid.' }, 400)
      }

      return await handleUpload(form, supabase)
    }

    const body = await parseJson(request)
    const action = typeof body.action === 'string' ? body.action : ''

    if (action === 'finalize') {
      return await handleFinalize(body, supabase)
    }

    if (action === 'cleanup') {
      const submissionId = typeof body.submissionId === 'string' ? body.submissionId : ''
      return await handleCleanup(submissionId, supabase)
    }

    if (action === 'delivery-status') {
      return await handleDeliveryStatus(body, request, supabase)
    }

    return jsonResponse({ error: 'The requested action is not recognized.' }, 400)
  } catch (error) {
    const isSizeError = error instanceof RangeError

    console.error('Photobooth submission request failed:', errorMessage(error))

    return jsonResponse({
      error: isSizeError
        ? errorMessage(error)
        : 'The photo submission request is invalid.',
    }, isSizeError ? 413 : 400)
  }
})
