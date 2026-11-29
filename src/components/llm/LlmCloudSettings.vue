<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'

import { CLOUD_SERVICES } from '@/llm/catalog.ts'
import { logInWithOpenRouter } from '@/llm/openRouterLogin.ts'
import { useLlmStore } from '@/stores/llm.js'

const llmStore = useLlmStore()

const service = computed(() => llmStore.cloudService)
const modelItems = computed(() =>
  llmStore.models.map((model) => ({ title: model.name, value: model.id }))
)

const apiKey = computed({
  get: () => llmStore.apiKeys[service.value.id] ?? '',
  set: (key) => (llmStore.apiKeys[service.value.id] = key.trim())
})

const isLoggedIn = computed(() =>
  Boolean(llmStore.settings.hasOpenRouterLogin && llmStore.apiKeys.openrouter)
)
const usesLogin = computed(() => isLoggedIn.value && service.value.id === 'openrouter')
const loginError = ref('')
let loginController = null
const isLoggingIn = ref(false)

function setService(serviceId) {
  llmStore.settings.cloudServiceId = serviceId
  llmStore.refreshModels()
}

async function logIn() {
  loginController = new AbortController()
  loginError.value = ''
  isLoggingIn.value = true
  try {
    llmStore.apiKeys.openrouter = await logInWithOpenRouter(
      window.location.origin + window.location.pathname,
      loginController.signal
    )
    llmStore.settings.hasOpenRouterLogin = true
    setService('openrouter')
  } catch (error) {
    if (error.code !== 'aborted') loginError.value = error.message
  } finally {
    isLoggingIn.value = false
  }
}

function logOut() {
  delete llmStore.apiKeys.openrouter
  llmStore.settings.hasOpenRouterLogin = false
  llmStore.refreshModels()
}

onBeforeUnmount(() => loginController?.abort())
</script>

<template>
  <div>
    <v-alert
      type="warning"
      variant="tonal"
      density="compact"
      class="mb-3"
      icon="mdi-cloud-upload-outline"
    >
      Cloud models run on the provider’s servers: titles, abstracts, and keywords of your session
      are sent to {{ service.name }} and billed to your account there. Nothing is sent before you
      ask for an AI feature.
    </v-alert>

    <div class="login mb-3">
      <template v-if="isLoggedIn">
        <div class="d-flex flex-wrap align-center ga-2">
          <span>
            <v-icon size="small" color="success">mdi-check-circle-outline</v-icon>
            Logged in with OpenRouter
          </span>
          <v-btn v-if="!usesLogin" class="ml-auto" @click="setService('openrouter')">Use</v-btn>
          <v-btn :class="{ 'ml-auto': usesLogin }" prepend-icon="mdi-logout" @click="logOut">
            Log out
          </v-btn>
        </div>
        <p class="is-size-7 mt-2">
          OpenRouter issued a key for PUREsuggest. Logging out removes it from this browser; to
          limit or revoke it, see the
          <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noopener"
            >keys of your OpenRouter account</a
          >.
        </p>
      </template>
      <template v-else>
        <div class="d-flex flex-wrap align-center ga-2">
          <template v-if="isLoggingIn">
            <span role="status">
              <v-progress-circular indeterminate size="16" width="2" class="mr-1" />
              Waiting for your confirmation in the OpenRouter window…
            </span>
            <v-btn class="ml-auto" @click="loginController.abort()">Cancel</v-btn>
          </template>
          <v-btn
            v-else
            class="has-background-ai has-text-white"
            prepend-icon="mdi-login"
            @click="logIn"
          >
            Log in with OpenRouter
          </v-btn>
        </div>
        <p v-if="loginError" class="is-size-7 has-text-danger mt-2" role="alert">
          {{ loginError }}
        </p>
        <p class="is-size-7 mt-2">
          No key to copy: OpenRouter gives access to the models of many providers and issues a key
          for PUREsuggest that you can limit and revoke in your account there.
        </p>
      </template>
    </div>

    <p v-if="!usesLogin" class="is-size-7 mb-2"><b>Or use your own API key:</b></p>

    <v-select
      :model-value="service.id"
      :items="CLOUD_SERVICES"
      item-title="name"
      item-value="id"
      label="Service"
      density="compact"
      hide-details
      class="mb-3"
      @update:model-value="setService"
    />

    <v-text-field
      v-if="!service.baseUrl"
      v-model="llmStore.settings.cloudCustomBaseUrl"
      label="Address of the OpenAI-compatible API"
      placeholder="https://…/v1"
      density="compact"
      hide-details
      class="mb-3"
      @change="llmStore.refreshModels()"
    />

    <template v-if="!usesLogin">
      <v-text-field
        v-model="apiKey"
        :label="`${service.name} API key`"
        type="password"
        autocomplete="off"
        density="compact"
        hide-details
        @change="llmStore.refreshModels()"
      />
      <p class="is-size-7 mt-1 mb-2">
        <template v-if="service.keyUrl">
          <a :href="service.keyUrl" target="_blank" rel="noopener">Create a key</a> ·
        </template>
        The key is only sent to {{ service.name }}.
      </p>
    </template>
    <v-checkbox
      v-model="llmStore.settings.rememberApiKeys"
      density="compact"
      hide-details
      label="Remember keys in this browser"
    />
    <p class="is-size-7 mb-3">
      Otherwise, keys are forgotten when you close the page (and a login is needed again).
      Remembered keys are stored unencrypted in this browser and are readable for anyone using it;
      prefer a key with a spending limit.
    </p>

    <v-combobox
      v-model="llmStore.modelId"
      :items="modelItems"
      :return-object="false"
      :loading="llmStore.isLoadingModels"
      label="Model"
      density="compact"
      hide-details
      class="mb-1"
    />
    <p v-if="llmStore.modelsError" class="is-size-7 has-text-danger" role="alert">
      {{ llmStore.modelsError }}
    </p>

    <v-checkbox
      v-model="llmStore.hasRemoteConsent"
      density="compact"
      hide-details
      class="mt-2"
      :label="`Allow sending session data to ${service.name} when I use AI features.`"
    />
  </div>
</template>

<style scoped>
.login {
  padding: 0.75rem;
  border: 1px solid rgba(0, 0, 0, 0.15);
  border-radius: 6px;
}
</style>
