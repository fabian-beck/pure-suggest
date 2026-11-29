import { createPinia } from 'pinia'
import { createApp } from 'vue'
import VueTippy from 'vue-tippy'
import 'vuetify/styles'
import { createVuetify } from 'vuetify'
import * as components from 'vuetify/components'
import * as directives from 'vuetify/directives'

import App from './App.vue'
import { labelIconControlByTooltip } from './lib/TooltipLabels.js'
import { deliverOpenRouterLoginCode } from './llm/openRouterLogin.ts'
import packageInfo from './../package.json'

// Icons
import '@mdi/font/css/materialdesignicons.css'

// Bulma CSS
import 'bulma/css/bulma.css'

// Bulma color overrides (must be imported after Bulma)
import './assets/bulma-color-overrides.css'

// VueTippy
import 'tippy.js/dist/tippy.css'

const app = createApp(App)
const appMeta = {
  name: 'PUREsuggest',
  nameHtml:
    '<span class="has-text-primary">PURE&ThinSpace;</span><span class="has-text-info">suggest</span>',
  subtitle: 'Citation-based literature search',
  version: packageInfo.version
}
app.provide('appMeta', appMeta)
const pinia = createPinia()
app.use(pinia)
// Pin to light: Vuetify 4 defaults defaultTheme to 'system', which would follow the OS dark mode
const vuetify = createVuetify({
  components,
  directives,
  theme: {
    defaultTheme: 'light'
  }
})
app.use(vuetify)
app.use(VueTippy, {
  maxWidth: 'min(400px,70vw)',
  directive: 'tippy', // => v-tippy
  component: 'tippy', // => <tippy/>
  defaultProps: {
    allowHTML: true,
    onCreate: labelIconControlByTooltip,
    onAfterUpdate: labelIconControlByTooltip
  }
})

// A window OpenRouter returned to from a login only hands the result to the window waiting for it
deliverOpenRouterLoginCode(window.location.search).then((isLoginReturn) => {
  if (!isLoginReturn) return app.mount('#app')
  window.history.replaceState(null, '', window.location.pathname)
  document.querySelector('#app').textContent =
    'Logged in with OpenRouter. You can close this window and return to PUREsuggest.'
  window.close()
})
