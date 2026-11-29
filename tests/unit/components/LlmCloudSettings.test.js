import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import LlmCloudSettings from '@/components/llm/LlmCloudSettings.vue'
import { logInWithOpenRouter } from '@/llm/openRouterLogin.ts'
import { LlmError } from '@/llm/types.ts'
import { useLlmStore } from '@/stores/llm.js'

vi.mock('@/llm/openRouterLogin.ts', () => ({ logInWithOpenRouter: vi.fn() }))

describe('LlmCloudSettings', () => {
  let llmStore
  let wrapper

  const findButton = (text) =>
    wrapper.findAll('button').find((button) => button.text().includes(text))

  beforeEach(() => {
    localStorage.clear()
    const pinia = createPinia()
    setActivePinia(pinia)
    llmStore = useLlmStore()
    llmStore.settings.mode = 'cloud'
    vi.spyOn(llmStore, 'refreshModels').mockResolvedValue()
    wrapper = mount(LlmCloudSettings, {
      global: {
        plugins: [pinia],
        stubs: {
          'v-btn': { template: '<button><slot></slot></button>' },
          'v-alert': { template: '<div><slot></slot></div>' },
          'v-text-field': { props: ['label'], template: '<input :aria-label="label" />' },
          'v-select': true,
          'v-combobox': true,
          'v-checkbox': true,
          'v-icon': true,
          'v-progress-circular': true
        }
      }
    })
  })

  it('offers the login next to entering an own key', () => {
    expect(findButton('Log in with OpenRouter')).toBeDefined()
    expect(wrapper.find('input[aria-label="OpenAI API key"]').exists()).toBe(true)
  })

  it('uses the key OpenRouter issues on login, without sending data before consent', async () => {
    let finishLogin
    logInWithOpenRouter.mockReturnValue(new Promise((resolve) => (finishLogin = resolve)))

    await findButton('Log in with OpenRouter').trigger('click')
    expect(wrapper.text()).toContain('Waiting for your confirmation')
    expect(logInWithOpenRouter).toHaveBeenCalledWith(
      window.location.origin + window.location.pathname,
      expect.any(AbortSignal)
    )

    finishLogin('sk-or-v1-issued')
    await flushPromises()

    expect(llmStore.apiKeys.openrouter).toBe('sk-or-v1-issued')
    expect(llmStore.settings.cloudServiceId).toBe('openrouter')
    expect(llmStore.refreshModels).toHaveBeenCalled()
    expect(wrapper.text()).toContain('Logged in with OpenRouter')
    expect(wrapper.find('input[aria-label="OpenRouter API key"]').exists()).toBe(false)
    expect(llmStore.hasRemoteConsent).toBe(false)
    expect(llmStore.setupIssue).not.toBe('')
  })

  it('removes the key on logout', async () => {
    logInWithOpenRouter.mockResolvedValue('sk-or-v1-issued')
    await findButton('Log in with OpenRouter').trigger('click')
    await flushPromises()

    await findButton('Log out').trigger('click')

    expect(llmStore.apiKeys.openrouter).toBeUndefined()
    expect(findButton('Log in with OpenRouter')).toBeDefined()
    expect(wrapper.find('input[aria-label="OpenRouter API key"]').exists()).toBe(true)
  })

  it('reports a failed login and stops waiting on cancelling', async () => {
    logInWithOpenRouter.mockRejectedValueOnce(new LlmError('permission', 'Pop-ups are blocked.'))
    await findButton('Log in with OpenRouter').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').text()).toBe('Pop-ups are blocked.')

    logInWithOpenRouter.mockImplementationOnce(
      (callbackUrl, signal) =>
        new Promise((resolve, reject) =>
          signal.addEventListener('abort', () => reject(new LlmError('aborted', 'Cancelled.')))
        )
    )
    await findButton('Log in with OpenRouter').trigger('click')
    await findButton('Cancel').trigger('click')
    await flushPromises()

    expect(findButton('Log in with OpenRouter')).toBeDefined()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(llmStore.apiKeys.openrouter).toBeUndefined()
  })
})
