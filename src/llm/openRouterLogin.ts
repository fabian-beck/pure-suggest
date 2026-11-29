/**
 * Login with OpenRouter (OAuth with PKCE): instead of pasting a key, the user authorizes
 * the application at OpenRouter, which issues a key of its own for it in the user's account.
 * The user can limit and revoke that key there. No secret of the application is involved.
 */
import { fetchOrThrow } from './transport.ts'
import { LlmError } from './types.ts'

const AUTHORIZATION_URL = 'https://openrouter.ai/auth'
const KEY_EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys'
// Connects the window OpenRouter returns to with the window that started the login
const CHANNEL_NAME = 'openRouterLogin'
const HANDOVER_TIMEOUT_MS = 2000

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

/**
 * Opens the OpenRouter login in a new window, waits for the user to authorize the
 * application there, and returns the key issued for it. The secret proving that the returned
 * code belongs to this login never leaves the memory of this page.
 * @param callbackUrl Address of the application, to which OpenRouter returns with the code.
 */
export async function logInWithOpenRouter(
  callbackUrl: string,
  signal?: AbortSignal
): Promise<string> {
  // Opened before anything asynchronous: browsers only allow new windows right on a click
  const loginWindow = window.open('about:blank', '_blank')
  if (!loginWindow) {
    throw new LlmError(
      'permission',
      'The browser blocked the login window. Allow pop-ups for this page and try again.'
    )
  }
  loginWindow.opener = null

  const channel = new BroadcastChannel(CHANNEL_NAME)
  try {
    const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
    const challenge = toBase64Url(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
    )
    // Tells the return of this login from other addresses carrying a code
    const state = toBase64Url(crypto.getRandomValues(new Uint8Array(16)))
    const code = await new Promise<string>((resolve, reject) => {
      channel.onmessage = ({ data }) => {
        if (!data.code || data.state !== state) return
        channel.postMessage({ isReceived: true })
        resolve(data.code)
      }
      signal?.addEventListener('abort', () => {
        loginWindow.close()
        reject(new LlmError('aborted', 'The login was cancelled.'))
      })
      loginWindow.location.href = `${AUTHORIZATION_URL}?${new URLSearchParams({
        callback_url: callbackUrl,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        // Name under which the key appears in the user's account
        key_label: 'PUREsuggest'
      })}`
    })
    const response = await fetchOrThrow(
      KEY_EXCHANGE_URL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
        signal
      },
      'Could not reach OpenRouter. Check your internet connection.'
    )
    const { key } = (await response.json()) as { key?: string }
    if (!key) throw new LlmError('invalid-response', 'OpenRouter did not issue a key.')
    return key
  } finally {
    channel.close()
  }
}

/**
 * To be called in a window when it loads: if OpenRouter returned to it from a login, hands
 * the code to the window that started the login.
 * @param search Query string of the address of the window.
 * @returns Whether a waiting window took the code, so that this window has served its purpose.
 */
export async function deliverOpenRouterLoginCode(search: string): Promise<boolean> {
  const parameters = new URLSearchParams(search)
  const code = parameters.get('code')
  if (!code) return false
  const channel = new BroadcastChannel(CHANNEL_NAME)
  try {
    return await new Promise<boolean>((resolve) => {
      channel.onmessage = ({ data }) => data.isReceived && resolve(true)
      setTimeout(() => resolve(false), HANDOVER_TIMEOUT_MS)
      channel.postMessage({ code, state: parameters.get('state') })
    })
  } finally {
    channel.close()
  }
}
