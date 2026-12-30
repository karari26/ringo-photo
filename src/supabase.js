import { createClient } from '@supabase/supabase-js'

let supabaseClient

function getSupabaseClient() {
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
  const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY

  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to your .env file.')
  }

  if (!supabaseClient) supabaseClient = createClient(supabaseUrl, supabaseKey)
  return supabaseClient
}

export async function sendPhotoSubmission(payload) {
  return getSupabaseClient().functions.invoke('send-photo-email', { body: payload })
}

async function uploadSubmissionAsset(supabase, submissionId, asset, photo) {
  const payload = new FormData()
  payload.set('action', 'upload')
  payload.set('submissionId', submissionId)
  payload.set('asset', asset)
  payload.set('photo', photo, `${asset}.jpg`)

  const { data, error } = await supabase.functions.invoke('save-photobooth-submission', { body: payload })
  if (error || data?.success !== true) {
    throw new Error(data?.error || error?.message || `Photo ${asset} could not be saved.`)
  }
}

async function photoDataUrlToBlob(dataUrl) {
  const response = await fetch(dataUrl)
  if (!response.ok) throw new Error('The source photo could not be processed.')
  const photo = await response.blob()
  if (photo.type !== 'image/jpeg' || photo.size === 0) {
    throw new Error('Source photos must be valid JPEG files.')
  }
  return photo
}

export async function savePhotoboothSubmission({
  submissionId,
  photos,
  finalPhoto,
  fullName,
  email,
  telegramUsername,
  message,
  frame,
  consent,
}) {
  if (!Array.isArray(photos) || photos.length !== 4 || photos.some(photo => !photo)) {
    throw new Error('Add all four source photos before saving.')
  }
  if (!(finalPhoto instanceof Blob) || finalPhoto.type !== 'image/jpeg' || finalPhoto.size === 0) {
    throw new Error('The final composite photo is invalid.')
  }

  const supabase = getSupabaseClient()
  const sessionId = submissionId || crypto.randomUUID()

  try {
    for (let index = 0; index < photos.length; index += 1) {
      const sourcePhoto = await photoDataUrlToBlob(photos[index])
      await uploadSubmissionAsset(supabase, sessionId, `source-${index + 1}`, sourcePhoto)
    }
    await uploadSubmissionAsset(supabase, sessionId, 'final', finalPhoto)
  } catch (error) {
    try {
      const { data, error: cleanupError } = await supabase.functions.invoke(
        'save-photobooth-submission',
        { body: { action: 'cleanup', submissionId: sessionId } },
      )
      if (cleanupError || data?.success !== true) {
        console.error('Unable to clean up an incomplete photo upload:', cleanupError?.message || data?.error)
      }
    } catch (cleanupError) {
      console.error('Unable to clean up an incomplete photo upload:', cleanupError)
    }
    throw error
  }

  const { data, error } = await supabase.functions.invoke('save-photobooth-submission', {
    body: {
      action: 'finalize',
      submissionId: sessionId,
      fullName,
      email,
      telegramUsername,
      message,
      frame,
      consent,
    },
  })

  if (error || data?.success !== true) {
    throw new Error(data?.error || error?.message || 'Supabase did not confirm that the photos were saved.')
  }

  return data
}
