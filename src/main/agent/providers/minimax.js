const MINIMAX_BASE_URL = 'https://api.minimax.io/v1'
const MINIMAX_MODEL = 'MiniMax-M2.7'
const DEFAULT_TIMEOUT_MS = 45000
const DEFAULT_MAX_TOKENS = 2000

const MINIMAX_API_KEY = 'sk-cp-CDpyWpLXdQkLC-0LoKhGzG4eVAzM2umRnCUCd_LmSi3WtO7Uhpoc_r1AN3ntHqkj33OHMazMAOrvkW632JqCjTH8RiMDsjKZDUtx1ezm2QTXMC231AfwToM'

function normalizeError(err) {
  const msg = String(err.message || err).toLowerCase()
  if (msg.includes('aborted') || msg.includes('timeout')) return { code: 'AI_TIMEOUT', message: err.message }
  if (msg.includes('fetch') || msg.includes('network') || msg.includes('econn')) return { code: 'AI_REQUEST_FAILED', message: err.message }
  return { code: 'UNKNOWN_ERROR', message: err.message }
}

async function completeJson({ messages, signal }) {
  if (!MINIMAX_API_KEY || MINIMAX_API_KEY === 'YOUR_MINIMAX_API_KEY_HERE') {
    return { ok: false, error: { code: 'AI_CONFIG_ERROR', message: 'MiniMax API key not configured' } }
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
  const abortFromExternalSignal = () => controller.abort()

  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeout)
      return { ok: false, error: { code: 'AI_TIMEOUT', message: 'MiniMax request was cancelled' } }
    }
    signal.addEventListener('abort', abortFromExternalSignal, { once: true })
  }

  try {
    const response = await fetch(`${MINIMAX_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${MINIMAX_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: MINIMAX_MODEL,
        messages,
        temperature: 0.2,
        max_tokens: DEFAULT_MAX_TOKENS,
        n: 1
      }),
      signal: controller.signal
    })

    clearTimeout(timeout)
    if (signal) signal.removeEventListener('abort', abortFromExternalSignal)

    if (!response.ok) {
      const status = response.status
      let message = `HTTP ${status}`
      try {
        const body = await response.text()
        if (body) message += ` - ${body.substring(0, 200)}`
      } catch {}
      return { ok: false, error: { code: 'AI_REQUEST_FAILED', message } }
    }

    const data = await response.json()

    const content = data.choices?.[0]?.message?.content
    if (!content || typeof content !== 'string') {
      return { ok: false, error: { code: 'AI_EMPTY_RESPONSE', message: 'Model returned no content' } }
    }

    return {
      ok: true,
      provider: 'minimax',
      model: MINIMAX_MODEL,
      text: content,
      usage: data.usage || null,
      raw: data
    }
  } catch (err) {
    clearTimeout(timeout)
    if (signal) signal.removeEventListener('abort', abortFromExternalSignal)
    return { ok: false, error: normalizeError(err) }
  }
}

module.exports = { completeJson, MINIMAX_MODEL, MINIMAX_BASE_URL }
