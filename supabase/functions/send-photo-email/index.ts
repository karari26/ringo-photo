const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const MAX_PHOTO_BYTES = 5 * 1024 * 1024
const MAX_REQUEST_BYTES = MAX_PHOTO_BYTES + 128 * 1024
const TELEGRAM_SEND_PHOTO_MAX_BYTES = 10 * 1024 * 1024
const ALLOWED_FRAMES = ['washi', 'sakura', 'sumi', 'akane']
const ALLOWED_SERVICES = ['email', 'telegram']

type DeliveryService = 'email' | 'telegram'

type Submission = {
  fullName: string
  email: string
  telegramUsername: string
  message: string
  frame: string
  photoBytes: Uint8Array
}

type ServiceResult = {
  attempted: boolean
  success: boolean | null
  error: string
}

const jsonResponse = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })

const htmlEscapes: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, character => htmlEscapes[character] ?? character)

const formValue = (form: FormData, key: string) => {
  const value = form.get(key)
  return typeof value === 'string' ? value.trim() : ''
}

const validEmail = (value: string) =>
  value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Pengiriman gagal.'

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length))
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

async function readBoundedBody(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) return new Uint8Array()

  const chunks: Uint8Array[] = []
  let totalBytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    totalBytes += value.byteLength
    if (totalBytes > MAX_REQUEST_BYTES) {
      try {
        await reader.cancel()
      } catch (error) {
        console.error('Unable to cancel an oversized request stream:', errorMessage(error))
      }
      throw new RangeError('Request body exceeds the allowed size.')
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

async function sendOwnerEmail(
  apiKey: string,
  from: string,
  ownerEmail: string,
  details: Submission,
) {
  const safeName = escapeHtml(details.fullName)
  const safeEmail = escapeHtml(details.email)
  const safeUsername = escapeHtml(details.telegramUsername || 'Tidak diisi')
  const safeMessage = escapeHtml(details.message || 'Tidak ada pesan')
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [ownerEmail],
      reply_to: details.email,
      subject: 'New Photobooth Submission',
      text: [
        `Nama: ${details.fullName}`,
        `Email: ${details.email}`,
        `Username Telegram: ${details.telegramUsername || 'Tidak diisi'}`,
        `Frame: ${details.frame}`,
        '',
        'Pesan:',
        details.message || 'Tidak ada pesan',
      ].join('\n'),
      html: `<h2>New Photobooth Submission</h2><p><strong>Nama:</strong> ${safeName}</p><p><strong>Email:</strong> ${safeEmail}</p><p><strong>Username Telegram:</strong> ${safeUsername}</p><p><strong>Frame:</strong> ${escapeHtml(details.frame)}</p><p><strong>Pesan:</strong></p><p style="white-space:pre-wrap">${safeMessage}</p><p>Photo strip final terlampir.</p>`,
      attachments: [{
        filename: 'japan-photobooth-strip.jpg',
        content: bytesToBase64(details.photoBytes),
      }],
    }),
  })

  if (!response.ok) throw new Error(`Layanan email menolak permintaan (${response.status}).`)
}

async function sendOwnerTelegram(
  token: string,
  chatId: string,
  details: Submission,
) {
  const caption = [
    'New Photobooth Submission',
    `Nama: ${details.fullName}`,
    `Email: ${details.email}`,
    `Username Telegram: ${details.telegramUsername || 'Tidak diisi'}`,
    `Frame: ${details.frame}`,
    `Pesan: ${details.message || 'Tidak ada pesan'}`,
  ].join('\n')
  if (caption.length > 1024) throw new Error('Caption Telegram terlalu panjang.')

  const useDocument = details.photoBytes.length > TELEGRAM_SEND_PHOTO_MAX_BYTES
  const mediaField = useDocument ? 'document' : 'photo'
  const method = useDocument ? 'sendDocument' : 'sendPhoto'
  const formData = new FormData()
  formData.append('chat_id', chatId)
  formData.append('caption', caption)
  const photoBytes = new Uint8Array(details.photoBytes.length)
  photoBytes.set(details.photoBytes)
  formData.append(mediaField, new Blob([photoBytes.buffer], { type: 'image/jpeg' }), 'japan-photobooth-strip.jpg')

  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    body: formData,
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || result?.ok !== true) {
    throw new Error(`Telegram menolak permintaan (${response.status}).`)
  }
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405)
  }

  const contentLength = Number(request.headers.get('content-length') || 0)
  if (contentLength > MAX_REQUEST_BYTES) {
    return jsonResponse({ error: 'Ukuran request terlalu besar. Batas foto final adalah 5 MB.' }, 413)
  }

  let requestBody: Uint8Array
  try {
    requestBody = await readBoundedBody(request)
  } catch (error) {
    const status = error instanceof RangeError ? 413 : 400
    return jsonResponse({ error: status === 413 ? 'Ukuran request terlalu besar.' : 'Request tidak dapat dibaca.' }, status)
  }

  let form: FormData
  try {
    const boundedRequest = new Request(request.url, {
      method: 'POST',
      headers: request.headers,
      body: requestBody,
    })
    form = await boundedRequest.formData()
  } catch {
    return jsonResponse({ error: 'Format upload tidak valid.' }, 400)
  }

  const fullName = formValue(form, 'fullName')
  const email = formValue(form, 'email')
  const telegramUsername = formValue(form, 'telegramUsername')
  const message = formValue(form, 'message')
  const frame = formValue(form, 'frame')
  const consent = formValue(form, 'consent')
  const photo = form.get('photo')
  let requestedServices: DeliveryService[]

  try {
    const value: unknown = JSON.parse(formValue(form, 'services'))
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.some(service => typeof service !== 'string' || !ALLOWED_SERVICES.includes(service)) ||
      new Set(value).size !== value.length
    ) {
      return jsonResponse({ error: 'Tujuan pengiriman tidak valid.' }, 400)
    }
    requestedServices = value as DeliveryService[]
  } catch {
    return jsonResponse({ error: 'Tujuan pengiriman tidak valid.' }, 400)
  }

  if (fullName.length < 2 || fullName.length > 100 || /[\u0000-\u001f\u007f]/.test(fullName)) {
    return jsonResponse({ error: 'Nama harus berisi 2 hingga 100 karakter.' }, 400)
  }
  if (!validEmail(email)) {
    return jsonResponse({ error: 'Alamat email tidak valid.' }, 400)
  }
  if (
    telegramUsername.length > 33 ||
    (telegramUsername && !/^@?[A-Za-z0-9_]{5,32}$/.test(telegramUsername))
  ) {
    return jsonResponse({ error: 'Username Telegram tidak valid.' }, 400)
  }
  if (message.length > 500) {
    return jsonResponse({ error: 'Pesan maksimal 500 karakter.' }, 400)
  }
  if (!ALLOWED_FRAMES.includes(frame)) {
    return jsonResponse({ error: 'Pilihan frame tidak valid.' }, 400)
  }
  if (consent !== 'true') {
    return jsonResponse({ error: 'Persetujuan pengiriman foto wajib diberikan.' }, 400)
  }
  if (!(photo instanceof File) || photo.type !== 'image/jpeg' || photo.size === 0 || photo.size > MAX_PHOTO_BYTES) {
    return jsonResponse({ error: 'File final harus berupa JPEG dengan ukuran maksimal 5 MB.' }, 400)
  }

  const photoBytes = new Uint8Array(await photo.arrayBuffer())
  if (
    photoBytes.length < 4 ||
    photoBytes[0] !== 0xff ||
    photoBytes[1] !== 0xd8 ||
    photoBytes[photoBytes.length - 2] !== 0xff ||
    photoBytes[photoBytes.length - 1] !== 0xd9
  ) {
    return jsonResponse({ error: 'Konten file tidak valid sebagai JPEG.' }, 400)
  }

  const details: Submission = {
    fullName,
    email,
    telegramUsername,
    message,
    frame,
    photoBytes,
  }
  const apiKey = Deno.env.get('RESEND_API_KEY') || ''
  const from = Deno.env.get('PHOTO_EMAIL_FROM') || ''
  const ownerEmail = Deno.env.get('PHOTO_OWNER_EMAIL') || ''
  const telegramToken = Deno.env.get('TELEGRAM_BOT_TOKEN') || ''
  const telegramChatId = Deno.env.get('TELEGRAM_CHAT_ID') || ''
  const results: Record<DeliveryService, ServiceResult> = {
    email: { attempted: false, success: null, error: '' },
    telegram: { attempted: false, success: null, error: '' },
  }

  const dispatch = async (
    service: DeliveryService,
    operation: () => Promise<void>,
    configurationError: string,
  ) => {
    if (!requestedServices.includes(service)) return
    results[service] = { attempted: true, success: false, error: '' }
    try {
      if (configurationError) throw new Error(configurationError)
      await operation()
      results[service] = { attempted: true, success: true, error: '' }
    } catch (error) {
      const message = errorMessage(error)
      console.error(`${service} delivery failed: ${message}`)
      results[service] = { attempted: true, success: false, error: message }
    }
  }

  await Promise.all([
    dispatch(
      'email',
      () => sendOwnerEmail(apiKey, from, ownerEmail, details),
      !apiKey || !from || !ownerEmail
        ? 'Layanan email belum dikonfigurasi oleh admin.'
        : !validEmail(ownerEmail)
          ? 'Alamat Gmail admin belum dikonfigurasi dengan benar.'
          : '',
    ),
    dispatch(
      'telegram',
      () => sendOwnerTelegram(telegramToken, telegramChatId, details),
      !telegramToken || !telegramChatId
        ? 'Layanan Telegram belum dikonfigurasi oleh admin.'
        : '',
    ),
  ])

  const success = requestedServices.every(service => results[service].success === true)
  return jsonResponse({ success, services: results })
})
