<script setup>
import { computed, nextTick, ref, watch } from 'vue'

import { useAiChat } from '@/composables/useAiChat.js'
import { useAppState } from '@/composables/useAppState.js'
import { useModalManager } from '@/composables/useModalManager.js'
import { useLlmStore } from '@/stores/llm.js'
import { useModalStore } from '@/stores/modal.js'
import { useSessionStore } from '@/stores/session.js'

const EXAMPLES = [
  'What are the main themes of my selected publications?',
  'Which suggested publications are literature surveys?',
  'Find more publications on the main topic of my selection.',
  'Set keywords that fit my selection.',
  'Show only publications since 2020.'
]

const sessionStore = useSessionStore()
const modalStore = useModalStore()
const llmStore = useLlmStore()
const { openLlmSettingsModal } = useModalManager()
const { sendChatMessage, stopAnswer, undoActions } = useAiChat()
const { isEmpty } = useAppState()

const draft = ref('')
const conversationEnd = ref(null)

const messages = computed(() => sessionStore.aiChatMessages)
const isWriting = computed(() => Boolean(messages.value.at(-1)?.isWriting))

/** Splits a text into plain parts and web addresses, which are shown as links. */
function splitLinks(text) {
  return text.split(/(https?:\/\/\S+)/).flatMap((part, index) => {
    if (index % 2 === 0) return part ? [{ text: part }] : []
    // Punctuation that ends the sentence is not part of the address
    let end = part.length
    while ('.,;:!?)]'.includes(part[end - 1])) end--
    return [{ text: part.slice(0, end), href: part.slice(0, end) }, { text: part.slice(end) }]
  })
}

/** What an answer did to publications: those it marked and those it added to the selection. */
function paperGroups(message) {
  const count = (papers) => `${papers.length} publication${papers.length === 1 ? '' : 's'}`
  return [
    {
      papers: message.added ?? [],
      icon: 'mdi-plus-circle-outline',
      label: `Added ${count(message.added ?? [])} to the selected publications`
    },
    {
      papers: message.papers ?? [],
      icon: 'mdi-robot-outline',
      label: `Marked ${count(message.papers ?? [])} as AI recommended`
    }
  ].filter((group) => group.papers.length)
}

function send(text) {
  if (isWriting.value || llmStore.setupIssue || !text.trim()) return
  draft.value = ''
  sendChatMessage(text.trim())
}

watch(
  () => modalStore.isAiChatModalDialogShown,
  (isShown) => {
    if (!isShown) return
    llmStore.warmUp()
    // A message the chat was opened with is sent right away, or kept until a model is set up
    draft.value = modalStore.aiChatRequest || draft.value
    modalStore.aiChatRequest = ''
    send(draft.value)
  }
)

// Keep the newest message in view while the conversation grows
watch(
  messages,
  async () => {
    await nextTick()
    conversationEnd.value?.scrollIntoView?.({ block: 'end' })
  },
  { deep: true }
)
</script>

<template>
  <ModalDialog
    v-model="modalStore.isAiChatModalDialogShown"
    title="AI chat"
    icon="mdi-forum-outline"
    header-color="ai"
  >
    <template #header-menu>
      <CompactButton
        icon="mdi-delete-outline has-text-white"
        :disabled="!messages.length || isWriting"
        v-tippy="'Clear the conversation'"
        @click="sessionStore.aiChatMessages = []"
      />
    </template>
    <div class="content">
      <div v-if="!messages.length">
        <p v-if="isEmpty">
          Describe the topic you want to explore. The AI model searches the publication databases by
          keywords on its own and adds fitting publications as seeds to your selection; you can undo
          this.
        </p>
        <p v-else>
          Ask an AI model about your session. It reads your selected and suggested publications,
          keywords, and filters, and can set keywords and filters for you. Publications it singles
          out are marked as AI recommended and shown first in the lists. It can also search the
          publication databases by keywords on its own and add what it finds to your selection.
        </p>
        <p class="is-size-7">
          Search keywords are sent to OpenAlex and Crossref, as in the regular search, also if the
          model itself runs on this device.
        </p>
        <div v-if="!isEmpty" class="d-flex flex-wrap ga-2">
          <v-chip
            v-for="example in EXAMPLES"
            :key="example"
            label
            role="button"
            tabindex="0"
            :disabled="Boolean(llmStore.setupIssue)"
            @click="send(example)"
            @keydown.enter="send(example)"
          >
            {{ example }}
          </v-chip>
        </div>
      </div>

      <div
        v-for="(message, index) in messages"
        :key="index"
        class="message"
        :class="`is-${message.role}`"
      >
        <v-icon v-if="message.role === 'assistant'" class="mr-2 has-text-ai">
          mdi-robot-outline
        </v-icon>
        <div class="bubble">
          <div
            v-for="(search, searchIndex) in message.searches"
            :key="searchIndex"
            class="is-size-7"
            role="status"
          >
            <v-progress-circular
              v-if="search.count === null"
              indeterminate
              size="14"
              width="2"
              class="mr-1"
            />
            <v-icon v-else size="small" class="mr-1">mdi-magnify</v-icon>
            {{ search.count === null ? 'Searching for' : 'Searched for' }}
            {{ search.queries.map((query) => `“${query}”`).join(', ')
            }}<template v-if="search.count !== null"
              >: {{ search.count }} new publication{{ search.count === 1 ? '' : 's' }}</template
            ><template v-else>…</template>
          </div>
          <div class="text">
            <template v-for="(part, partIndex) in splitLinks(message.text)" :key="partIndex">
              <a v-if="part.href" :href="part.href" target="_blank" rel="noopener">{{
                part.text
              }}</a>
              <template v-else>{{ part.text }}</template>
            </template>
          </div>
          <div
            v-if="message.isWriting && !message.text && message.searches?.at(-1)?.count !== null"
            class="is-size-7"
            role="status"
          >
            <v-progress-circular indeterminate size="14" width="2" class="mr-1" />
            {{ message.searches?.length ? 'Reading the search results…' : 'Reading your session…' }}
          </div>
          <div v-for="action in message.actions" :key="action.label" class="action">
            <v-icon size="small" class="mr-1">mdi-auto-fix</v-icon>{{ action.label }}
          </div>
          <div v-for="group in paperGroups(message)" :key="group.icon" class="marked">
            <div class="action">
              <v-icon size="small" class="mr-1 has-text-ai">{{ group.icon }}</v-icon>{{
                group.label
              }}
            </div>
            <div v-for="paper in group.papers" :key="paper.doi" class="is-size-7">
              <b>{{ paper.title || paper.doi }}</b>
              <span v-if="paper.authorShort">
                ({{ paper.authorShort }}<template v-if="paper.year">, {{ paper.year }}</template
                >)</span
              >
              – <i>{{ paper.explanation }}</i>
            </div>
          </div>
          <v-btn
            v-if="message.undo"
            size="small"
            variant="text"
            class="px-2"
            prepend-icon="mdi-undo"
            @click="undoActions(message)"
          >
            Undo changes
          </v-btn>
          <div v-if="message.isUndone" class="is-size-7">These changes were undone.</div>
          <div v-if="message.isStopped" class="is-size-7">Stopped.</div>
          <div v-if="message.error" class="has-text-danger" role="alert">{{ message.error }}</div>
        </div>
      </div>
      <div ref="conversationEnd"></div>
    </div>
    <template #footer>
      <div class="chat-footer has-background-ai-95">
        <p v-if="llmStore.setupIssue" class="is-size-7 mb-2">
          <v-icon size="small" color="warning">mdi-alert-outline</v-icon>
          {{ llmStore.setupIssue }}
        </p>
        <v-textarea
          v-else
          v-model="draft"
          class="dialog-initial-focus mb-2"
          :label="
            isEmpty
              ? 'Describe the topic to find publications on'
              : 'Ask about your session, to find publications, or for keywords and filters'
          "
          hint="Enter sends the message, Shift+Enter starts a new line."
          persistent-hint
          rows="1"
          max-rows="6"
          auto-grow
          density="compact"
          autocomplete="off"
          @keydown.enter.exact.prevent="send(draft)"
        >
          <template #append-inner>
            <v-btn v-if="isWriting" size="small" variant="text" class="px-2" @click="stopAnswer()">
              Stop
            </v-btn>
            <v-btn
              v-else
              size="small"
              variant="text"
              class="px-2"
              :disabled="!draft.trim()"
              @click="send(draft)"
            >
              Send
            </v-btn>
          </template>
        </v-textarea>
        <div class="d-flex flex-wrap align-center ga-2">
          <LlmEngineChip v-if="llmStore.settings.mode" />
          <v-btn
            prepend-icon="mdi-cog"
            :class="{ 'dialog-initial-focus': llmStore.setupIssue }"
            @click="openLlmSettingsModal()"
          >
            {{ llmStore.settings.mode ? 'Change model' : 'Choose model' }}
          </v-btn>
        </div>
      </div>
    </template>
  </ModalDialog>
</template>

<style scoped lang="scss">
.message {
  display: flex;
  align-items: flex-start;
  margin-bottom: 0.75rem;

  &.is-user {
    justify-content: flex-end;
  }

  & .bubble {
    max-width: min(85%, 44rem);
    padding: 0.5rem 0.75rem;
    border-radius: 8px;
    background-color: var(--ai-color-95);
  }

  &.is-user .bubble {
    background-color: rgba(0, 0, 0, 0.07);
  }

  & .text {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  & .action {
    margin-top: 0.25rem;
    font-weight: 600;
  }
}

.chat-footer {
  padding: 0.75rem calc(0.5rem + 1%);
}
</style>
