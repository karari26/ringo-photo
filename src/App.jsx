import { useEffect, useRef, useState } from 'react'
import './App.css'
import { savePhotoboothSubmission } from './supabase'

const PHOTO_COUNT = 4
const MAX_UPLOAD_FILE_BYTES = 8 * 1024 * 1024
const MAX_UPLOAD_PIXELS = 24_000_000
const OUTPUT_MAX_DIMENSION = 1600
const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const ACCEPTED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp']
const FRAMES = [
  { id: 'washi', name: 'Washi', note: 'Natural paper', background: '#f5f0e5', ink: '#292720', accent: '#a48c68' },
  { id: 'sakura', name: 'Sakura', note: 'Petal pink', background: '#f6e8e8', ink: '#503b3c', accent: '#be7478' },
  { id: 'sumi', name: 'Sumi', note: 'Soft charcoal', background: '#282927', ink: '#f5f0e5', accent: '#d8b27b' },
  { id: 'akane', name: 'Akane', note: 'Vermilion red', background: '#a9322a', ink: '#fff9ee', accent: '#f2d9bb' },
]

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

function loadImage(source) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('This image could not be opened. Choose a valid image file.'))
    image.src = source
  })
}

function drawContain(context, image, x, y, width, height, background) {
  const scale = Math.min(width / image.width, height / image.height)
  const drawnWidth = image.width * scale
  const drawnHeight = image.height * scale
  const drawnX = x + (width - drawnWidth) / 2
  const drawnY = y + (height - drawnHeight) / 2

  context.fillStyle = background
  context.fillRect(x, y, width, height)
  context.drawImage(image, drawnX, drawnY, drawnWidth, drawnHeight)
}

async function fileToPhoto(file) {
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase()
  if (!ACCEPTED_TYPES.includes(file.type) && !ACCEPTED_EXTENSIONS.includes(extension)) {
    throw new Error('Choose a JPG, JPEG, PNG, or WEBP file.')
  }
  if (file.size === 0 || file.size > MAX_UPLOAD_FILE_BYTES) {
    throw new Error('Each photo must be 8 MB or smaller.')
  }

  const objectUrl = URL.createObjectURL(file)
  try {
    const image = await loadImage(objectUrl)
    if (image.naturalWidth * image.naturalHeight > MAX_UPLOAD_PIXELS) {
      throw new Error('The image resolution is too large. Choose a photo under 24 megapixels.')
    }

    const scale = Math.min(1, OUTPUT_MAX_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(image.naturalWidth * scale)
    canvas.height = Math.round(image.naturalHeight * scale)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Your browser could not process the photo.')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.9)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

async function createPhotoStrip(photos, frameId) {
  const frame = FRAMES.find(item => item.id === frameId)
  if (!frame || photos.length !== PHOTO_COUNT || photos.some(photo => !photo)) {
    throw new Error('Add all four photos before creating your photo strip.')
  }

  const images = await Promise.all(photos.map(loadImage))
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Your browser could not process the photos.')

  const width = 1000
  const photoWidth = 840
  const photoHeight = 520
  const photoGap = 30
  const headerHeight = 195
  const footerHeight = 190
  const padding = 44
  canvas.width = width
  canvas.height = headerHeight + padding + PHOTO_COUNT * photoHeight + (PHOTO_COUNT - 1) * photoGap + footerHeight

  context.fillStyle = frame.background
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.strokeStyle = frame.accent
  context.lineWidth = 3
  context.strokeRect(22, 22, canvas.width - 44, canvas.height - 44)

  context.textAlign = 'center'
  context.fillStyle = frame.ink
  context.font = '600 32px "Noto Sans JP", sans-serif'
  context.fillText('RINGO PHOTO', width / 2, 80)
  context.fillStyle = frame.accent
  context.font = '20px "Noto Sans JP", sans-serif'
  context.fillText('TOKYO PHOTO CLUB  ·  04 FRAMES', width / 2, 122)
  context.fillStyle = frame.accent
  context.fillRect(width / 2 - 25, 148, 50, 2)

  images.forEach((image, index) => {
    const x = (width - photoWidth) / 2
    const y = headerHeight + index * (photoHeight + photoGap)
    context.fillStyle = frame.accent
    context.fillRect(x - 5, y - 5, photoWidth + 10, photoHeight + 10)
    drawContain(context, image, x, y, photoWidth, photoHeight, frame.background)
    context.textAlign = 'left'
    context.fillStyle = frame.ink
    context.font = '500 16px "Noto Sans JP", sans-serif'
    context.fillText(`0${index + 1}`, x, y + photoHeight + 23)
  })

  context.textAlign = 'center'
  context.fillStyle = frame.ink
  context.font = '30px "Zen Old Mincho", serif'
  context.fillText('思い出を、あなたらしく。', width / 2, canvas.height - 98)
  context.fillStyle = frame.accent
  context.font = '15px "Noto Sans JP", sans-serif'
  context.fillText('A MOMENT TO KEEP  ·  RINGO PHOTO', width / 2, canvas.height - 58)

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (blob) resolve(blob)
        else reject(new Error('Could not create the final photo file.'))
      },
      'image/jpeg',
      0.92,
    )
  })
}

function App() {
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const artworkUrlRef = useRef('')
  const renderRequestRef = useRef(0)
  const sendLockRef = useRef(false)
  const submissionIdRef = useRef('')
  const bulkUploadRef = useRef(null)
  const [page, setPage] = useState('home')
  const [captureMode, setCaptureMode] = useState('')
  const [photos, setPhotos] = useState([])
  const [frame, setFrame] = useState('washi')
  const [facingMode, setFacingMode] = useState('user')
  const [stream, setStream] = useState(null)
  const [cameraReady, setCameraReady] = useState(false)
  const [retakeIndex, setRetakeIndex] = useState(null)
  const [cameraError, setCameraError] = useState('')
  const [uploadError, setUploadError] = useState('')
  const [countdown, setCountdown] = useState(null)
  const [sequenceStatus, setSequenceStatus] = useState('')
  const [isCapturing, setIsCapturing] = useState(false)
  const [isProcessingPhotos, setIsProcessingPhotos] = useState(false)
  const [artwork, setArtwork] = useState(null)
  const [isRendering, setIsRendering] = useState(false)
  const [renderError, setRenderError] = useState('')
  const [form, setForm] = useState({
    fullName: '',
    email: '',
    telegramUsername: '',
    message: '',
  })
  const [consent, setConsent] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [submissionError, setSubmissionError] = useState('')

  useEffect(() => {
    if (page !== 'camera' || !stream || !videoRef.current) return
    const video = videoRef.current
    let disposed = false
    const markReady = () => {
      if (!disposed && video.videoWidth > 0) setCameraReady(true)
    }
    const startPreview = () => {
      video.play().then(markReady).catch(() => {
        if (!disposed) setCameraError('The camera preview could not start. Check your browser camera permissions.')
      })
    }

    video.addEventListener('loadedmetadata', startPreview)
    video.addEventListener('loadeddata', markReady)
    video.addEventListener('playing', markReady)
    video.srcObject = stream
    startPreview()

    return () => {
      disposed = true
      video.removeEventListener('loadedmetadata', startPreview)
      video.removeEventListener('loadeddata', markReady)
      video.removeEventListener('playing', markReady)
      video.srcObject = null
    }
  }, [stream, page])

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach(track => track.stop())
    if (artworkUrlRef.current) URL.revokeObjectURL(artworkUrlRef.current)
  }, [])

  const releaseArtwork = () => {
    renderRequestRef.current += 1
    if (artworkUrlRef.current) URL.revokeObjectURL(artworkUrlRef.current)
    artworkUrlRef.current = ''
    setArtwork(null)
  }

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach(track => track.stop())
    streamRef.current = null
    setStream(null)
    setCameraReady(false)
  }

  const prepareArtwork = async (sessionPhotos, sessionFrame) => {
    const renderRequest = renderRequestRef.current + 1
    renderRequestRef.current = renderRequest
    setIsRendering(true)
    setRenderError('')
    setArtwork(null)

    try {
      const blob = await createPhotoStrip(sessionPhotos, sessionFrame)
      if (renderRequestRef.current !== renderRequest) return
      const url = URL.createObjectURL(blob)
      if (artworkUrlRef.current) URL.revokeObjectURL(artworkUrlRef.current)
      artworkUrlRef.current = url
      setArtwork({ blob, url })
    } catch (error) {
      if (renderRequestRef.current === renderRequest) setRenderError(error.message)
    } finally {
      if (renderRequestRef.current === renderRequest) setIsRendering(false)
    }
  }

  const startPhotobooth = () => {
    stopCamera()
    releaseArtwork()
    setPage('studio')
    setCaptureMode('')
    setPhotos([])
    setFrame('washi')
    setRetakeIndex(null)
    setCameraError('')
    setUploadError('')
    setSubmissionError('')
    submissionIdRef.current = ''
  }

  const requestCamera = async (nextFacing = facingMode) => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('This browser does not support camera access. Open the site over HTTPS or localhost.')
      return false
    }

    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: nextFacing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      })
      const previousStream = streamRef.current
      const actualFacingMode = nextStream.getVideoTracks()[0]?.getSettings().facingMode
      const resolvedFacingMode = actualFacingMode === 'user' || actualFacingMode === 'environment'
        ? actualFacingMode
        : nextFacing
      streamRef.current = nextStream
      setCameraReady(false)
      setStream(nextStream)
      setFacingMode(resolvedFacingMode)
      setCameraError(resolvedFacingMode === nextFacing
        ? ''
        : 'The requested camera is unavailable; your device camera will still be used.')
      previousStream?.getTracks().forEach(track => track.stop())
      return true
    } catch (error) {
      console.error('Camera access failed:', error)
      setCameraError('Could not access the camera. Allow camera access, then try again.')
      return false
    }
  }

  const chooseCamera = async () => {
    setCaptureMode('camera')
    setRetakeIndex(null)
    setCameraError('')
    setPhotos([])
    setPage('camera')
    await requestCamera('user')
  }

  const chooseUpload = () => {
    stopCamera()
    setCaptureMode('upload')
    setPhotos([])
    setUploadError('')
    setPage('studio')
  }

  const openCameraRetake = async index => {
    setRetakeIndex(index)
    setCameraError('')
    setSequenceStatus('')
    setPage('camera')
    await requestCamera(facingMode)
  }

  const captureFromVideo = () => {
    const video = videoRef.current
    if (!video || !video.videoWidth) throw new Error('The camera is not ready yet. Wait a moment, then try again.')
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Your browser could not capture a photo.')
    if (facingMode === 'user') {
      context.translate(canvas.width, 0)
      context.scale(-1, 1)
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.92)
  }

  const countdownAndCapture = async () => {
    for (let number = 3; number > 0; number -= 1) {
      setCountdown(number)
      await wait(1000)
    }
    setCountdown(null)
    return captureFromVideo()
  }

  const captureFourPhotos = async () => {
    if (isCapturing || !stream || !cameraReady) return
    setCameraError('')
    setIsCapturing(true)

    try {
      if (retakeIndex !== null) {
        setSequenceStatus(`Retaking photo ${retakeIndex + 1}…`)
        const replacement = await countdownAndCapture()
        const updatedPhotos = photos.map((photo, index) => index === retakeIndex ? replacement : photo)
        setPhotos(updatedPhotos)
        setRetakeIndex(null)
        stopCamera()
        setPage('design')
        await prepareArtwork(updatedPhotos, frame)
        return
      }

      const capturedPhotos = []
      for (let index = 0; index < PHOTO_COUNT; index += 1) {
        setSequenceStatus(`Photo ${index + 1} of ${PHOTO_COUNT}`)
        setPhotos([...capturedPhotos])
        capturedPhotos.push(await countdownAndCapture())
        setPhotos([...capturedPhotos])
        if (index < PHOTO_COUNT - 1) {
          setCountdown('・')
          setSequenceStatus(`Get ready for photo ${index + 2}…`)
          await wait(1400)
        }
      }
      setPhotos(capturedPhotos)
      stopCamera()
      setPage('design')
      await prepareArtwork(capturedPhotos, frame)
    } catch (error) {
      console.error('Photo capture failed:', error)
      setCameraError(error.message || 'The photo could not be captured. Please try again.')
    } finally {
      setCountdown(null)
      setIsCapturing(false)
    }
  }

  const switchCamera = async () => {
    const nextFacing = facingMode === 'user' ? 'environment' : 'user'
    await requestCamera(nextFacing)
  }

  const handleBulkUpload = async event => {
    const input = event.currentTarget
    const files = Array.from(input.files || [])
    input.value = ''
    if (files.length !== PHOTO_COUNT) {
      setUploadError('Select exactly 4 photos to start your session.')
      return
    }

    setIsProcessingPhotos(true)
    setUploadError('')
    try {
      const uploadedPhotos = await Promise.all(files.map(fileToPhoto))
      setPhotos(uploadedPhotos)
    } catch (error) {
      setUploadError(error.message)
    } finally {
      setIsProcessingPhotos(false)
    }
  }

  const handlePhotoReplace = async (index, event) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    input.value = ''
    if (!file) return

    setIsProcessingPhotos(true)
    setUploadError('')
    try {
      const replacement = await fileToPhoto(file)
      const updatedPhotos = photos.map((photo, photoIndex) => photoIndex === index ? replacement : photo)
      setPhotos(updatedPhotos)
      if (page === 'design') prepareArtwork(updatedPhotos, frame)
    } catch (error) {
      setUploadError(error.message)
    } finally {
      setIsProcessingPhotos(false)
    }
  }

  const continueToDesign = () => {
    if (photos.length !== PHOTO_COUNT || photos.some(photo => !photo) || isProcessingPhotos) return
    setPage('design')
    prepareArtwork(photos, frame)
  }

  const selectFrame = nextFrame => {
    if (isRendering || nextFrame === frame) return
    setFrame(nextFrame)
    prepareArtwork(photos, nextFrame)
  }

  const updateForm = event => {
    setForm(current => ({ ...current, [event.target.name]: event.target.value }))
    setSubmissionError('')
  }

  const downloadPhoto = () => {
    if (!artwork) return
    const link = document.createElement('a')
    link.href = artwork.url
    link.download = 'ringo-photo-strip.jpg'
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  const saveSubmission = async () => {
    if (!artwork || sendLockRef.current) return
    sendLockRef.current = true
    setIsSaving(true)
    setSubmissionError('')
    if (!submissionIdRef.current) submissionIdRef.current = crypto.randomUUID()

    try {
      const result = await savePhotoboothSubmission({
        submissionId: submissionIdRef.current,
        photos,
        finalPhoto: artwork.blob,
        fullName: form.fullName.trim(),
        email: form.email.trim(),
        telegramUsername: form.telegramUsername.trim(),
        message: form.message.trim(),
        frame,
        consent,
      })
      if (!result?.success) throw new Error('Supabase did not confirm that your photos were saved.')
      setPage('success')
    } catch (error) {
      console.error('Photobooth submission save failed:', error)
      setSubmissionError(error.message || 'Your photos could not be saved. Please try again.')
    } finally {
      sendLockRef.current = false
      setIsSaving(false)
    }
  }

  const submitPhoto = event => {
    event.preventDefault()
    if (!artwork || isSaving || !consent) return
    void saveSubmission()
  }

  const resetSession = () => {
    stopCamera()
    releaseArtwork()
    setPage('studio')
    setCaptureMode('')
    setPhotos([])
    setFrame('washi')
    setRetakeIndex(null)
    setCameraError('')
    setUploadError('')
    setSubmissionError('')
    submissionIdRef.current = ''
    setConsent(false)
  }

  const returnHome = () => {
    stopCamera()
    releaseArtwork()
    setPage('home')
    setCaptureMode('')
    setPhotos([])
    setFrame('washi')
    setRetakeIndex(null)
    setCameraError('')
    setUploadError('')
    setSubmissionError('')
    submissionIdRef.current = ''
    setForm({ fullName: '', email: '', telegramUsername: '', message: '' })
    setConsent(false)
  }

  const currentStep = { studio: 1, camera: 1, design: 2, form: 3, success: 4 }[page]
  const selectedFrame = FRAMES.find(item => item.id === frame) || FRAMES[0]
  const photosComplete = photos.length === PHOTO_COUNT && photos.every(Boolean)

  return (
    <div className="app-shell">
      <header className="site-header">
        <a className="wordmark" href="#home" onClick={event => {
          event.preventDefault()
          returnHome()
        }}>
          <span className="wordmark-mark" aria-hidden="true">日</span>
          <span>RINGO <b>PHOTO</b></span>
        </a>
        <span className="header-note">A LITTLE MOMENT, KEPT FOREVER</span>
        <a
          className="header-link"
          href={page === 'home' ? '#experience' : '#home'}
          onClick={event => {
            if (page !== 'home') {
              event.preventDefault()
              returnHome()
            }
          }}
        >
          THE EXPERIENCE <span aria-hidden="true">↗</span>
        </a>
      </header>

      {page === 'home' && (
        <main id="home">
          <section className="hero-section">
            <div className="hero-copy">
              <p className="eyebrow"><span className="eyebrow-line" /> A JAPANESE-INSPIRED PHOTOBOOTH</p>
              <h1>Keep the<br /><em>little moments.</em></h1>
              <p className="hero-japanese">思い出を、あなたらしく。</p>
              <p className="hero-description">
                Make a memory, one frame at a time. Take your photos, find a frame that feels like you, and keep a little piece of today.
              </p>
              <button className="button button-dark" type="button" onClick={startPhotobooth}>
                START PHOTOBOOTH <span aria-hidden="true">↗</span>
              </button>
              <div className="hero-footnote"><span>01 — 04</span><span>YOUR MOMENT, YOUR WAY</span></div>
            </div>

            <div className="hero-art" aria-label="Photobooth strip design preview">
              <div className="sun-disc" />
              <span className="vertical-note">小さな思い出</span>
              <div className="sample-strip">
                <div className="sample-strip-head"><span>RINGO PHOTO</span><span>NO. 001</span></div>
                <div className="sample-image sample-image-one"><span>01</span></div>
                <div className="sample-image sample-image-two"><span>02</span></div>
                <div className="sample-image sample-image-three"><span>03</span></div>
                <div className="sample-image sample-image-four"><span>04</span></div>
                <div className="sample-strip-foot"><span>日々のかけら</span><span>2026</span></div>
              </div>
              <span className="hero-seal">写真</span>
              <span className="art-index">東京 / 001</span>
            </div>
          </section>

          <section className="experience-section" id="experience">
            <div className="section-intro">
              <p className="eyebrow"><span className="eyebrow-line" /> A QUIET LITTLE RITUAL</p>
              <h2>Simple by design.<br /><em>Yours by nature.</em></h2>
            </div>
            <div className="experience-grid">
              <article><span className="experience-number">01</span><span className="experience-icon" aria-hidden="true">◉</span><h3>Take a moment</h3><p>Capture four honest snapshots with your camera or photos from your device.</p></article>
              <article><span className="experience-number">02</span><span className="experience-icon" aria-hidden="true">▤</span><h3>Make it yours</h3><p>Choose a Japanese-inspired frame and preview your finished photo strip.</p></article>
              <article><span className="experience-number">03</span><span className="experience-icon" aria-hidden="true">↗</span><h3>Keep it close</h3><p>Download your strip or send it to the photobooth host.</p></article>
            </div>
          </section>
          <section className="closing-section">
            <span className="closing-kanji" aria-hidden="true">余白</span>
            <p className="eyebrow">YOUR STORY STARTS HERE</p>
            <h2>Ready when<br /><em>you are.</em></h2>
            <button className="button button-red" type="button" onClick={startPhotobooth}>START PHOTOBOOTH <span aria-hidden="true">↗</span></button>
          </section>
        </main>
      )}

      {page !== 'home' && (
        <main className="workflow">
          <div className="workflow-top">
            <div>
              <p className="eyebrow"><span className="eyebrow-line" /> RINGO PHOTO</p>
              <h1 className="workflow-title">
                {page === 'studio' && <>Choose how<br /><em>to capture.</em></>}
                {page === 'camera' && <>Let&apos;s make<br /><em>a memory.</em></>}
                {page === 'design' && <>A frame for<br /><em>your moment.</em></>}
                {page === 'form' && <>Send a little<br /><em>piece of today.</em></>}
                {page === 'success' && <>Your memory,<br /><em>on its way.</em></>}
              </h1>
            </div>
            <div className="step-list" aria-label="Session progress">
              {['Capture', 'Design', 'Details', 'Done'].map((step, index) => (
                <span className={currentStep >= index + 1 ? 'step active' : 'step'} key={step}>
                  <b>0{index + 1}</b>{step}
                </span>
              ))}
            </div>
          </div>

          {page === 'studio' && !captureMode && (
            <section className="capture-choice-panel">
              <p className="micro-label">01 / CHOOSE YOUR METHOD</p>
              <div className="capture-choice-grid">
                <button className="capture-choice" type="button" onClick={chooseCamera}>
                  <span className="capture-choice-icon" aria-hidden="true">◎</span>
                  <span className="micro-label">LIVE CAMERA</span>
                  <strong>TAKE PHOTO</strong>
                  <small>Four photos with your camera and a little countdown.</small>
                  <span className="choice-arrow" aria-hidden="true">↗</span>
                </button>
                <button className="capture-choice" type="button" onClick={chooseUpload}>
                  <span className="capture-choice-icon" aria-hidden="true">▧</span>
                  <span className="micro-label">FROM YOUR DEVICE</span>
                  <strong>UPLOAD PHOTO</strong>
                  <small>Choose four JPG, PNG, or WEBP photos.</small>
                  <span className="choice-arrow" aria-hidden="true">↗</span>
                </button>
              </div>
              <button className="back-link" type="button" onClick={returnHome}>← Back to home</button>
            </section>
          )}

          {page === 'studio' && captureMode === 'upload' && (
            <section className="upload-panel">
              <div className="upload-heading">
                <div><span className="micro-label">02 / UPLOAD FOUR PHOTOS</span><h2>Choose your moments.</h2></div>
                <button className="text-button" type="button" onClick={() => { setCaptureMode(''); setPhotos([]); setUploadError('') }}>← Choose another method</button>
              </div>
              <input
                ref={bulkUploadRef}
                className="visually-hidden"
                type="file"
                accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                multiple
                onChange={handleBulkUpload}
              />
              <button className="button button-dark upload-select-button" type="button" onClick={() => bulkUploadRef.current?.click()} disabled={isProcessingPhotos}>
                {isProcessingPhotos ? <><span className="button-spinner" /> Processing photos…</> : <>Select 4 photos <span aria-hidden="true">↗</span></>}
              </button>
              <p className="upload-hint">JPG, JPEG, PNG, or WEBP · max 8 MB and 24 MP per photo.</p>
              {uploadError && <p className="inline-error" role="alert">{uploadError}</p>}
              <div className="captured-grid upload-grid">
                {Array.from({ length: PHOTO_COUNT }, (_, index) => (
                  <label className={photos[index] ? 'captured-tile filled upload-tile' : 'captured-tile upload-tile'} key={index}>
                    {photos[index] ? <img src={photos[index]} alt={`Uploaded photo ${index + 1}`} /> : <span>0{index + 1}<small>CHOOSE PHOTO</small></span>}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                      aria-label={`Select or replace photo ${index + 1}`}
                      onChange={event => handlePhotoReplace(index, event)}
                      disabled={isProcessingPhotos}
                    />
                    {photos[index] && <span className="tile-replace-label">Replace 0{index + 1}</span>}
                  </label>
                ))}
              </div>
              <div className="studio-actions">
                <button className="text-button" type="button" onClick={resetSession}>↶ Start over</button>
                <button className="button button-dark" type="button" onClick={continueToDesign} disabled={!photosComplete || isProcessingPhotos}>
                  Preview photo strip <span aria-hidden="true">↗</span>
                </button>
              </div>
            </section>
          )}

          {page === 'camera' && (
            <section className="studio-panel camera-panel">
              <div className="camera-panel-heading">
                <div><span className="micro-label">{retakeIndex === null ? '01 / FOUR-PHOTO SEQUENCE' : `RETAKE PHOTO 0${retakeIndex + 1}`}</span><h2>{retakeIndex === null ? 'Ready for your close-up?' : 'Let’s try that one again.'}</h2></div>
                <button className="text-button flip-camera" type="button" onClick={switchCamera} disabled={isCapturing || !stream}>↻ Switch camera</button>
              </div>
              <div className="camera-stage">
                <video ref={videoRef} className={facingMode === 'user' ? 'camera-video mirrored' : 'camera-video'} autoPlay playsInline muted />
                <div className="camera-overlay-frame" aria-hidden="true"><span>RINGO PHOTO</span></div>
                {countdown !== null && <span key={countdown} className="countdown" aria-live="assertive">{countdown}</span>}
                {(!stream || !cameraReady) && !cameraError && <div className="camera-placeholder"><span>◎</span><p>Preparing your camera…</p></div>}
                {!cameraReady && cameraError && <div className="camera-placeholder camera-placeholder-error"><span>!</span><p>{cameraError}</p><button className="text-button" type="button" onClick={() => requestCamera(facingMode)}>Try camera again ↗</button></div>}
              </div>
              {cameraError && <p className="inline-error" role="alert">{cameraError}</p>}
              <div className="capture-row">
                <button className="shutter-button" type="button" onClick={captureFourPhotos} disabled={isCapturing || !stream || !cameraReady}>
                  <span className="shutter-icon" />{isCapturing ? 'Get ready…' : retakeIndex === null ? 'Start 4-photo sequence' : 'Capture replacement'}
                </button>
                <span className="capture-count">{retakeIndex === null ? `${String(photos.length).padStart(2, '0')} / 04 PHOTOS` : `PHOTO 0${retakeIndex + 1} / 04`}</span>
              </div>
              <p className="sequence-status" aria-live="polite">{sequenceStatus || (retakeIndex === null ? 'A 3-second countdown and a short pause between each photo.' : 'The replacement will return to your photo preview.')}</p>
              {retakeIndex === null && (
                <div className="captured-grid camera-thumbnails">
                  {Array.from({ length: PHOTO_COUNT }, (_, index) => (
                    <div className={photos[index] ? 'captured-tile filled' : 'captured-tile'} key={index}>
                      {photos[index] ? <img src={photos[index]} alt={`Captured photo ${index + 1}`} /> : <span>0{index + 1}</span>}
                    </div>
                  ))}
                </div>
              )}
              <div className="studio-actions">
                <button className="text-button" type="button" onClick={retakeIndex === null ? resetSession : () => { stopCamera(); setRetakeIndex(null); setPage('design') }} disabled={isCapturing}>
                  {retakeIndex === null ? '↶ Start over' : '← Back to preview'}
                </button>
              </div>
            </section>
          )}

          {page === 'design' && (
            <section className="design-panel">
              <div className="preview-column">
                <div className="preview-meta"><span className="micro-label">02 / FOUR-PHOTO STRIP</span><span>FINAL JPEG · 4 PHOTOS</span></div>
                <div className="strip-preview-wrap">
                  {artwork ? <img className="strip-preview-image" src={artwork.url} alt="Final photobooth strip preview" /> : <div className="strip-loading">{isRendering ? 'Preparing your photo strip…' : renderError || 'Your preview will appear here.'}</div>}
                </div>
                {renderError && <p className="inline-error" role="alert">{renderError}</p>}
              </div>
              <div className="design-controls">
                <div><span className="micro-label">03 / REVIEW & DESIGN</span><h2>Every frame, just right.</h2></div>
                <div className="review-photo-grid">
                  {photos.map((photo, index) => (
                    <div className="review-photo" key={index}>
                      <img src={photo} alt={`Photo ${index + 1} of 4`} />
                      <span className="review-photo-number">0{index + 1}</span>
                      <button type="button" onClick={() => openCameraRetake(index)} disabled={isRendering || isSaving}>Retake</button>
                      <label className="replace-photo-button">
                        Replace
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                          aria-label={`Replace photo ${index + 1}`}
                          onChange={event => handlePhotoReplace(index, event)}
                          disabled={isProcessingPhotos || isRendering}
                        />
                      </label>
                    </div>
                  ))}
                </div>
                {uploadError && <p className="inline-error" role="alert">{uploadError}</p>}
                <span className="micro-label frame-label">04 / CHOOSE A FRAME</span>
                <div className="frame-options" role="group" aria-label="Choose a photo frame">
                  {FRAMES.map(item => (
                    <button type="button" className={frame === item.id ? 'frame-choice active' : 'frame-choice'} onClick={() => selectFrame(item.id)} key={item.id} disabled={isRendering}>
                      <span className={`frame-swatch frame-swatch-${item.id}`} />
                      <span><b>{item.name}</b><small>{item.note}</small></span>
                      <span className="choice-check" aria-hidden="true">{frame === item.id ? '✓' : ''}</span>
                    </button>
                  ))}
                </div>
                <p className="design-caption">Each photo is fitted without cropping. Your final strip is one downloadable JPEG image.</p>
                <div className="studio-actions">
                  <button className="text-button" type="button" onClick={resetSession} disabled={isSaving}>↶ Start over</button>
                  <button className="button button-dark" type="button" onClick={() => setPage('form')} disabled={!artwork || isRendering || Boolean(renderError)}>
                    Continue <span aria-hidden="true">↗</span>
                  </button>
                </div>
                <button className="download-link" type="button" onClick={downloadPhoto} disabled={!artwork}>↓ DOWNLOAD PHOTO</button>
              </div>
            </section>
          )}

          {page === 'form' && (
            <section className="form-panel">
              <div className="form-preview">
                {artwork && <img className="form-strip-image" src={artwork.url} alt="Your final photo strip" />}
                <p>4 photos <span>·</span> {selectedFrame.name} frame</p>
              </div>
              <form className="delivery-form" onSubmit={submitPhoto}>
                <span className="micro-label">05 / SESSION DETAILS</span>
                <h2>Save your photos and session details</h2>
                <p className="form-intro">Your original photos, final photo strip, and session details will be stored privately in Supabase.</p>
                <label htmlFor="fullName">Full name <span>*</span></label>
                <input id="fullName" name="fullName" autoComplete="name" required maxLength={100} value={form.fullName} onChange={updateForm} placeholder="Your name" />
                <label htmlFor="email">Email address <span>*</span></label>
                <input id="email" name="email" type="email" autoComplete="email" required maxLength={254} value={form.email} onChange={updateForm} placeholder="you@example.com" />
                <label htmlFor="telegramUsername">Telegram username <small>OPTIONAL</small></label>
                <input id="telegramUsername" name="telegramUsername" maxLength={33} pattern="@?[A-Za-z0-9_]{5,32}" title="Enter a Telegram username with 5–32 characters." value={form.telegramUsername} onChange={updateForm} placeholder="@yourusername" />
                <label htmlFor="message">Message or note <small>OPTIONAL</small></label>
                <textarea id="message" name="message" rows="3" maxLength={500} value={form.message} onChange={updateForm} placeholder="Leave a little message…" />
                {submissionError && <p className="inline-error" role="alert">{submissionError}</p>}
                {isSaving && <p className="delivery-status" role="status">Saving your photos and session details…</p>}
                <label className="consent-label">
                  <input type="checkbox" required checked={consent} onChange={event => setConsent(event.target.checked)} />
                  <span>I agree to the storage of my photos and use of the information above to process this session.</span>
                </label>
                <div className="form-actions">
                  <button className="text-button" type="button" onClick={() => setPage('design')} disabled={isSaving}>← Back to design</button>
                  <button className="button button-red" type="submit" disabled={!artwork || isSaving || !consent}>
                    {isSaving ? <><span className="button-spinner" /> Saving…</> : <>SAVE PHOTOS <span aria-hidden="true">↗</span></>}
                  </button>
                </div>
                <p className="privacy-note"><span aria-hidden="true">◇</span> Your photos are stored in a private Supabase bucket, not at a public URL.</p>
              </form>
            </section>
          )}

          {page === 'success' && (
            <section className="success-panel">
              <span className="success-seal" aria-hidden="true">✓</span>
              <p className="eyebrow">PHOTO SAVED SECURELY</p>
              <h2>Thank you,<br /><em>{form.fullName}.</em></h2>
              <p className="success-copy">Your original photos and final photo strip have been securely saved in Supabase. Gmail delivery is queued through n8n when the backend webhook is configured.</p>
              {artwork && <img className="success-preview" src={artwork.url} alt="Final photo strip" />}
              <p className="delivery-status" role="status">Session saved in Supabase. Gmail delivery is handled through n8n.</p>
              <div className="success-actions">
                <button className="button button-dark" type="button" onClick={downloadPhoto}>DOWNLOAD PHOTO <span aria-hidden="true">↓</span></button>
                <button className="text-button" type="button" onClick={returnHome}>BACK TO HOME ↗</button>
              </div>
            </section>
          )}
        </main>
      )}

      <footer className="site-footer">
        <a className="wordmark" href="#home" onClick={event => { event.preventDefault(); returnHome() }}>
          <span className="wordmark-mark" aria-hidden="true">日</span><span>RINGO <b>PHOTO</b></span>
        </a>
        <span>思い出を、あなたらしく。</span>
        <span>MADE FOR THE MOMENTS IN BETWEEN</span>
      </footer>
    </div>
  )
}

export default App
