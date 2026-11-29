import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { jsonResponse, mockFetchRoutes } from '../../helpers/llmTestUtils.js'

import { deliverOpenRouterLoginCode, logInWithOpenRouter } from '@/llm/openRouterLogin.ts'

const CALLBACK_URL = 'https://example.org/pure-suggest/'

async function sha256Base64Url(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

describe('OpenRouter login', () => {
  let loginWindow

  /** Resolves with the address the login window is sent to. */
  async function loginUrl() {
    await vi.waitFor(() => expect(loginWindow.location.href).toBeDefined())
    return new URL(loginWindow.location.href)
  }

  beforeEach(() => {
    loginWindow = { location: {}, opener: window, close: vi.fn() }
    vi.stubGlobal(
      'open',
      vi.fn(() => loginWindow)
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends the user to OpenRouter and exchanges the returned code for a key', async () => {
    const fetchMock = mockFetchRoutes({
      '/api/v1/auth/keys': jsonResponse({ key: 'sk-or-v1-user-key', user_id: 'user_1' })
    })

    const login = logInWithOpenRouter(CALLBACK_URL)
    const openedUrl = await loginUrl()

    // The page the user logs in on gets no handle on this page
    expect(loginWindow.opener).toBeNull()
    expect(`${openedUrl.origin}${openedUrl.pathname}`).toBe('https://openrouter.ai/auth')
    expect(openedUrl.searchParams.get('callback_url')).toBe(CALLBACK_URL)
    expect(openedUrl.searchParams.get('code_challenge_method')).toBe('S256')

    // The window OpenRouter returns to hands the code over; other pages are not such returns
    expect(await deliverOpenRouterLoginCode('?session=abc')).toBe(false)
    expect(await deliverOpenRouterLoginCode('?code=auth-code-1')).toBe(true)

    expect(await login).toBe('sk-or-v1-user-key')
    const [url, request] = fetchMock.mock.calls[0]
    const body = JSON.parse(request.body)
    expect(url).toBe('https://openrouter.ai/api/v1/auth/keys')
    expect(request.method).toBe('POST')
    expect(body).toMatchObject({ code: 'auth-code-1', code_challenge_method: 'S256' })
    // Only the page that started the login knows the secret the challenge was derived from
    expect(body.code_verifier).toMatch(/^[\w-]{43}$/)
    expect(openedUrl.searchParams.get('code_challenge')).toBe(
      await sha256Base64Url(body.code_verifier)
    )
  })

  it('explains a blocked login window', async () => {
    window.open.mockReturnValue(null)

    await expect(logInWithOpenRouter(CALLBACK_URL)).rejects.toMatchObject({
      code: 'permission',
      message: expect.stringContaining('pop-ups')
    })
  })

  it('reports a code OpenRouter does not accept', async () => {
    mockFetchRoutes({
      '/api/v1/auth/keys': jsonResponse(
        { error: { message: 'Invalid code or code_verifier' } },
        403
      )
    })

    const login = logInWithOpenRouter(CALLBACK_URL)
    await loginUrl()
    deliverOpenRouterLoginCode('?code=wrong')

    await expect(login).rejects.toMatchObject({
      code: 'permission',
      message: 'Invalid code or code_verifier'
    })
  })

  it('can be cancelled while waiting for the user', async () => {
    const controller = new AbortController()
    const fetchMock = mockFetchRoutes({})

    const login = logInWithOpenRouter(CALLBACK_URL, controller.signal)
    await loginUrl()
    controller.abort()

    await expect(login).rejects.toMatchObject({ code: 'aborted' })
    expect(loginWindow.close).toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not take a code for a login when no window waits for it', async () => {
    vi.useFakeTimers()
    const delivery = deliverOpenRouterLoginCode('?code=stray')
    await vi.runAllTimersAsync()
    vi.useRealTimers()

    expect(await delivery).toBe(false)
  })
})
