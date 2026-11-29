import { useAppState } from '@/composables/useAppState.js'
import Filter from '@/core/Filter.js'
import Publication from '@/core/Publication.js'
import PublicationSearch from '@/core/PublicationSearch.js'
import { LlmError } from '@/llm/types.ts'
import {
  buildChatRequest,
  MAX_SEARCH_QUERIES,
  parseChatAnswer,
  parsePartialChatAnswer
} from '@/services/AiChatService.js'
import { useAuthorStore } from '@/stores/author.js'
import { useLlmStore } from '@/stores/llm.js'
import { useSessionStore } from '@/stores/session.js'

// Best results of a keyword search that the model gets to see
const RESULTS_PER_QUERY = 10

// Request of the answer being written, to stop it on demand
let answerController = null

/**
 * Runs keyword searches in the publication databases and returns them ({query, publications})
 * with their best results that are new: neither in the session (`sessionStore`) nor among the
 * publications found before (`knownDois`, which is extended).
 */
async function runSearches(queries, knownDois, sessionStore) {
  const results = await Promise.all(queries.map((query) => new PublicationSearch(query).execute()))
  return queries.map((query, index) => ({
    query,
    publications: results[index].results.slice(0, RESULTS_PER_QUERY).filter(({ doi, title }) => {
      // Results without title could not be loaded
      const isNew =
        title &&
        !knownDois.has(doi) &&
        !sessionStore.isSelected(doi) &&
        !sessionStore.isExcluded(doi)
      if (isNew) knownDois.add(doi)
      return isNew
    })
  }))
}

/**
 * Chat with the AI model about the session: the model answers questions on the selected and
 * suggested publications, can search the publication databases by keywords and select what it
 * finds, and can set keywords and filters; each change can be undone.
 */
export function useAiChat() {
  const sessionStore = useSessionStore()
  const llmStore = useLlmStore()
  const authorStore = useAuthorStore()
  const { updateScores, updateSuggestions, addPublicationsAndUpdate } = useAppState()

  /**
   * Applies a change the model asked for and returns its description for the user; `null`
   * if the action cannot be carried out as given.
   */
  function applyAction({ type, value }) {
    const { filter } = sessionStore
    if (type === 'setKeywords') {
      sessionStore.setBoostKeywordString(value)
      updateScores()
      return value ? `Keywords set to ${sessionStore.boostKeywordString}` : 'Keywords removed'
    }
    if (type === 'clearFilters') {
      sessionStore.filter = new Filter()
      return 'All filters removed'
    }
    filter.isActive = true
    if (type === 'setFilterText') {
      filter.string = value
      return value ? `Filter set: text “${value}”` : 'Text filter removed'
    }
    if (type === 'setFilterYears') {
      // "2015-2020", open ranges like "2015-", or a single year standing for itself
      const [yearStart, yearEnd = yearStart] = value.split(/[-–]/).map((year) => year.trim())
      if (![yearStart, yearEnd].every((year) => /^(\d{4})?$/.test(year))) return null
      filter.yearStart = yearStart
      filter.yearEnd = yearEnd
      return filter.isYearActive()
        ? `Filter set: years ${filter.yearStart}–${filter.yearEnd}`
        : 'Year filter removed'
    }
    const tags = Publication.TAGS.filter((tag) =>
      value
        .split(',')
        .map((id) => id.trim())
        .includes(tag.value)
    )
    filter.tags = tags.map((tag) => tag.value)
    return tags.length
      ? `Filter set: ${tags.map((tag) => tag.name.toLowerCase()).join(' or ')}`
      : 'Tag filter removed'
  }

  /**
   * Asks the model for its answer to the last message of the user, running the keyword
   * searches it asks for in between and showing them and the text being written in `answer`.
   * Returns the parsed answer and the publications listed for the model.
   */
  async function generateAnswer(answer) {
    const history = sessionStore.aiChatMessages.slice(0, -1)
    const searches = []
    const foundDois = new Set()
    for (;;) {
      const { papers: listedPublications, ...request } = buildChatRequest(
        {
          selectedPublications: sessionStore.selectedPublications,
          suggestedPublications: sessionStore.suggestedPublications,
          totalSuggestions: sessionStore.suggestion?.totalSuggestions ?? 0,
          boostKeywordString: sessionStore.boostKeywordString,
          filter: sessionStore.filter,
          sessionName: sessionStore.sessionName,
          excludedCount: sessionStore.excludedPublicationsCount,
          authors: authorStore.selectedPublicationsAuthors
        },
        history,
        llmStore.usableContextWindow,
        searches
      )
      const result = await llmStore.generate(
        { ...request, signal: answerController.signal },
        (status) => {
          if (status.phase === 'generate') answer.text = parsePartialChatAnswer(status.text)
        }
      )
      const parsed = parseChatAnswer(
        result.text,
        listedPublications,
        searches.flatMap(({ publications }) => publications)
      )
      const queries = parsed.searches.slice(0, MAX_SEARCH_QUERIES - searches.length)
      if (!queries.length) {
        if (parsed.answer) return { parsed, listedPublications }
        throw new LlmError('invalid-response', 'The model searched without coming to an answer.')
      }
      answer.text = ''
      answer.searches.push({ queries, count: null })
      const run = await runSearches(queries, foundDois, sessionStore)
      searches.push(...run)
      answer.searches.at(-1).count = run.flatMap(({ publications }) => publications).length
      if (answerController.signal.aborted) throw new LlmError('aborted', 'The answer was stopped.')
    }
  }

  /**
   * Sends a message of the user and adds the answer of the model to the conversation,
   * showing it while it is written and applying the changes it asks for.
   */
  async function sendChatMessage(text) {
    const messages = sessionStore.aiChatMessages
    messages.push({ role: 'user', text })
    messages.push({
      role: 'assistant',
      text: '',
      searches: [],
      papers: [],
      added: [],
      actions: [],
      isWriting: true
    })
    const answer = messages.at(-1)
    answerController = new AbortController()
    try {
      if (!llmStore.models.length) await llmStore.refreshModels()
      const { parsed, listedPublications } = await generateAnswer(answer)
      answer.text = parsed.answer
      if (!parsed.actions.length && !parsed.papers.length && !parsed.found.length) return
      // State to return to if the user undoes the changes
      answer.undo = {
        boostKeywordString: sessionStore.boostKeywordString,
        filter: JSON.parse(JSON.stringify(sessionStore.filter)),
        recommendations: sessionStore.publications
          .filter((publication) => publication.isAiRecommended)
          .map(({ doi, isAiRecommended }) => ({ doi, explanation: isAiRecommended }))
      }
      answer.actions = parsed.actions
        .map((action) => ({ ...action, label: applyAction(action) }))
        .filter((action) => action.label)
      const describe = ({ doi, explanation }) => {
        const { title, authorShort, year } = listedPublications.find(
          (publication) => publication.doi === doi
        )
        return { doi, title, authorShort, year, explanation }
      }
      if (parsed.papers.length) {
        // Papers the answer singles out are marked, replacing the marks of earlier answers
        sessionStore.markAiRecommendedPublications(parsed.papers)
        answer.papers = parsed.papers.map(describe)
      }
      if (parsed.found.length) {
        answer.added = parsed.found.map(describe)
        await addPublicationsAndUpdate(parsed.found.map(({ doi }) => doi))
        sessionStore.tagAiSelectedPublications(parsed.found)
      }
    } catch (error) {
      if (error.code === 'aborted') answer.isStopped = true
      else {
        console.error('Error in AI chat:', error)
        answer.error = error.message || 'The model could not answer.'
      }
    } finally {
      answer.isWriting = false
    }
  }

  function stopAnswer() {
    answerController?.abort()
  }

  /**
   * Restores selection, keywords, filters, and marked papers as they were before the changes
   * of an answer.
   */
  async function undoActions(answer) {
    const { recommendations, filter, boostKeywordString } = answer.undo
    answer.undo = null
    answer.isUndone = true
    const addedDois = answer.added.map(({ doi }) => doi)
    sessionStore.selectedPublications = sessionStore.selectedPublications.filter(
      (publication) => !addedDois.includes(publication.doi)
    )
    sessionStore.markAiRecommendedPublications(recommendations)
    sessionStore.filter = Object.assign(new Filter(), filter)
    sessionStore.setBoostKeywordString(boostKeywordString)
    if (addedDois.length) await updateSuggestions()
    else updateScores()
  }

  return { sendChatMessage, stopAnswer, undoActions }
}
