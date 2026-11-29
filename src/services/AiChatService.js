import Publication from '@/core/Publication.js'
import { estimateTokens, parseJsonAnswer, readPartialJsonString } from '@/llm/chat.ts'
import { LlmError } from '@/llm/types.ts'
import {
  DETAIL_LEVELS,
  normalizeExplanation,
  serializePublication
} from '@/services/AiRecommendationService.js'

const ANSWER_TOKENS = 1000
// Earlier messages passed on to the model (an odd number, so that they start with a message
// of the user), and the length each may have
const HISTORY_MESSAGES = 11
const HISTORY_MESSAGE_MAX_LENGTH = 2000
const MAIN_AUTHORS = 10
// Keyword searches the model may run to answer one message, and how many per request
export const MAX_SEARCH_QUERIES = 6
const SEARCH_QUERIES_PER_ANSWER = 3
const SEARCH_QUERY_MAX_LENGTH = 200

// Changes to the session the model may ask for
const ACTION_TYPES = [
  'setKeywords',
  'setFilterText',
  'setFilterYears',
  'setFilterTags',
  'clearFilters'
]

const INSTRUCTIONS = [
  'You are the assistant of PUREsuggest, a tool for citation-based literature search: the user selects papers, and the tool suggests papers that cite or are cited by them, ranked by a score that keywords can boost.',
  'Answer questions about the session data given below: the selected and suggested papers, the keywords, and the filters. Ground every statement in that data and say so if it does not contain the answer; of the suggestions, only the top-ranked ones may be listed.',
  `You can search the publication databases for papers that are not in the session: put up to ${SEARCH_QUERIES_PER_ANSWER} queries into "searches", each a few keywords as for a search engine (or a title or DOI), never a sentence. The tool runs them, lists the results under foundPapers, and asks you again; so while you search, keep "answer" to a brief note on what you are looking for and leave "papers" and "actions" empty. Search when the user asks to find papers or names a topic to start from, which is the usual case for a session without selected papers; do not search for what the session data answers. search.queriesRun are the queries already run for the current message, and search.queriesLeft is how many more you may run: try different keywords if the results miss the topic, and otherwise answer with "searches" empty.`,
  'Listing a found paper in "papers" adds it to the selected papers (the user can undo this), so work independently: choose the found papers that fit what the user asked for, usually three to eight, preferring influential and survey papers as starting points; never add papers that do not fit, and say so if nothing suitable was found. In the answer, summarize what you searched for and added.',
  'In the session data, score is the number of citation links between a paper and the selected papers (citesSelected and citedBySelected; selected papers count one extra), doubled for each matched keyword. citations and references are the numbers of papers known to cite it and to be cited by it. A DOI link has the form https://doi.org/<doi>.',
  'Write the answer for the user in plain text without Markdown, as short as the question allows. Refer to papers by first author and year or by title, never by id, position, or field names.',
  'Whenever your answer singles out some of the listed papers (for example those on a topic, of a kind, or that you recommend), list them in "papers" by id, each with a reason in one brief sentence. The tool marks them as "AI recommended" in its lists and shows them first, so the answer can summarize instead of enumerating them. Leave "papers" empty if the answer is not about specific papers. The papers of your earlier answers in this conversation are the ones you marked then, given by their current ids; when the user refers to them (for example as "these"), cover all of them.',
  'You can change the session through actions. Use them only if the user asks for a change, and say in the answer what you changed.',
  'setKeywords replaces the boost keywords; its value is a comma-separated list, with alternatives of one keyword separated by "|" (for example "visual|vis, network"); keywords are matched within paper titles; an empty value removes all keywords.',
  'setFilterText shows only papers whose title, authors, or venue contain the value. setFilterYears restricts the publication years; its value is "<first year>-<last year>", where either year may be left out (for example "2015-"). setFilterTags shows only papers with one of the given tags; its value is a comma-separated list of tag ids from availableTags. An empty value removes the respective filter. clearFilters removes all filters; its value is empty.',
  'Answer with a JSON object of the form {"answer":"<text for the user>","searches":["<keywords>"],"papers":[{"id":<id of a listed paper>,"reason":"<one sentence>"}],"actions":[{"type":"<action type>","value":"<value>"}]} and nothing else; leave the searches empty if nothing is to be searched, and the actions if nothing is to be changed.'
].join(' ')

const RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['answer', 'searches', 'papers', 'actions'],
  properties: {
    answer: { type: 'string' },
    searches: { type: 'array', items: { type: 'string' } },
    papers: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'reason'],
        properties: {
          id: { type: 'integer' },
          reason: { type: 'string' }
        }
      }
    },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'value'],
        properties: {
          type: { type: 'string', enum: ACTION_TYPES },
          value: { type: 'string' }
        }
      }
    }
  }
}

function describeFilters(filter) {
  const hasYears = filter.yearStart || filter.yearEnd
  const lists = [
    filter.applyToSelected && 'selected papers',
    filter.applyToSuggested && 'suggested papers'
  ]
  return {
    text: filter.string,
    years: hasYears ? `${filter.yearStart || ''}-${filter.yearEnd || ''}` : '',
    tags: filter.tags,
    authors: filter.authors,
    linkedToPapersWithDoi: filter.dois,
    isActive: filter.isActive,
    appliesTo: lists.filter(Boolean).join(' and ')
  }
}

/**
 * Describes a publication for the chat: beyond the description shared with the
 * recommendations, what is needed to cite it, link it, and judge its role in the session.
 * Details the publication lacks are left out.
 */
function describePaper(publication, id, detail) {
  const paper = { id, ...serializePublication(publication, detail), score: publication.score }
  if (!detail.includesMetadata) return paper
  const details = {
    doi: publication.doi,
    volume: publication.volume,
    issue: publication.issue,
    pages: publication.page,
    citesSelected: publication.citationCount,
    citedBySelected: publication.referenceCount,
    citations: publication.citationDois?.size,
    references: publication.referenceDois?.size,
    isRead: publication.isRead,
    aiRecommended: publication.isAiRecommended,
    concepts: publication.concepts
  }
  for (const [key, value] of Object.entries(details)) {
    if (value && !(Array.isArray(value) && !value.length)) paper[key] = value
  }
  return paper
}

/**
 * Describes the session as detailed as the token budget allows: selected papers first, then
 * the papers found by searches, then as many of the suggested ones (in their ranked order) as
 * fit. Returns the description (`context`) and the publications listed in it (`papers`), whose
 * 1-based position is their id.
 */
function describeSession(
  {
    selectedPublications,
    suggestedPublications,
    totalSuggestions,
    boostKeywordString,
    filter,
    sessionName,
    excludedCount,
    authors
  },
  searches,
  tokenBudget
) {
  const foundPublications = searches.flatMap(({ publications }) => publications)
  let context
  let listed
  for (const detail of DETAIL_LEVELS) {
    listed = []
    context = {
      sessionName,
      keywords: boostKeywordString,
      filters: describeFilters(filter),
      availableTags: Publication.TAGS.map(({ value, name }) => ({ id: value, name })),
      counts: {
        selected: selectedPublications.length,
        suggestionsLoaded: suggestedPublications.length,
        suggestionsListed: 0,
        suggestionsTotal: totalSuggestions,
        excluded: excludedCount
      },
      mainAuthors: authors
        .slice(0, MAIN_AUTHORS)
        .map(({ name, count }) => ({ name, selectedPapers: count })),
      search: {
        queriesRun: searches.map(({ query }) => query),
        queriesLeft: Math.max(0, MAX_SEARCH_QUERIES - searches.length)
      },
      selectedPapers: [],
      foundPapers: [],
      suggestedPapers: []
    }
    let remainingTokens = tokenBudget - estimateTokens(JSON.stringify(context))
    const addPapers = (publications, papers, isScored) => {
      for (const publication of publications) {
        const paper = describePaper(publication, listed.length + 1, detail)
        // Scores express links to the selected papers, which are not computed for found papers
        if (!isScored) delete paper.score
        remainingTokens -= estimateTokens(JSON.stringify(paper)) + 1
        if (remainingTokens < 0) return
        papers.push(paper)
        listed.push(publication)
      }
    }
    addPapers(selectedPublications, context.selectedPapers, true)
    addPapers(foundPublications, context.foundPapers, false)
    addPapers(suggestedPublications, context.suggestedPapers, true)
    context.counts.suggestionsListed = context.suggestedPapers.length
    if (
      context.foundPapers.length === foundPublications.length &&
      context.suggestedPapers.length === suggestedPublications.length
    ) {
      break
    }
  }
  return { context, papers: listed }
}

/**
 * Turns the messages so far ({role, text, papers, added, actions, isUndone}, ending with the
 * user's) into the conversation for the model: alternating between user and assistant and
 * starting with the user, as models require. Earlier answers appear in the format the model
 * writes, with the papers they marked or added given by their current ids (`idByDoi`).
 */
function serializeConversation(history, idByDoi) {
  const answered = []
  for (let index = 0; index + 1 < history.length; index += 2) {
    // A question whose answer failed or was stopped before any text is left out with it
    if (history[index + 1].text) answered.push(history[index], history[index + 1])
  }
  return [...answered, history.at(-1)].slice(-HISTORY_MESSAGES).map((message) => {
    // Cut without touching line breaks, which may structure a message
    const text = message.text.slice(0, HISTORY_MESSAGE_MAX_LENGTH)
    if (message.role === 'user') return { role: 'user', content: text }
    const singledOut = [...(message.papers ?? []), ...(message.added ?? [])]
    const papers = singledOut.map(({ doi, title, explanation }) =>
      // A paper that left the lists has no id anymore and is named by its title
      idByDoi.has(doi)
        ? { id: idByDoi.get(doi), reason: explanation }
        : { title, reason: explanation }
    )
    const actions = (message.actions ?? []).map(({ type, value }) => ({ type, value }))
    return {
      role: 'assistant',
      content: JSON.stringify(
        message.isUndone
          ? {
              answer: `${text} (The user has undone the changes of this answer.)`,
              searches: [],
              papers: [],
              actions: []
            }
          : { answer: text, searches: [], papers, actions }
      )
    }
  })
}

/**
 * Builds the chat request for the next answer of the assistant.
 * @param {Object} sessionData - Selected and suggested publications (with the total number of
 *   suggestions available), keywords, filter, session name, number of excluded publications,
 *   and the authors of the selected publications (most important first)
 * @param {Array} history - Messages so far, ending with the user's (see serializeConversation)
 * @param {number} contextWindow - Tokens available for prompt and answer
 * @param {Array} [searches] - Searches the model ran for the current message ({query,
 *   publications}), each with the publications only it found, which are not part of the session
 * @returns {{messages: Array, jsonSchema: Object, maxOutputTokens: number, papers: Array}}
 *   the request parts and the publications listed for the model (`papers`, which it refers
 *   to by their 1-based position).
 */
export function buildChatRequest(sessionData, history, contextWindow, searches = []) {
  // Sized with the longer form of marked papers, as ids are only known once the lists are set
  const draft = serializeConversation(history, new Map())
  const usedTokens = estimateTokens(INSTRUCTIONS + JSON.stringify(draft)) + ANSWER_TOKENS
  const { context, papers } = describeSession(sessionData, searches, contextWindow - usedTokens)
  const conversation = serializeConversation(
    history,
    new Map(papers.map((publication, index) => [publication.doi, index + 1]))
  )
  if (context.selectedPapers.length < sessionData.selectedPublications.length) {
    throw new LlmError(
      'context-overflow',
      'The context window of the model is too small for the selected publications. Choose a model or setting with a larger context window.'
    )
  }
  return {
    messages: [
      { role: 'system', content: `${INSTRUCTIONS}\n\nSession data:\n${JSON.stringify(context)}` },
      ...conversation
    ],
    jsonSchema: { name: 'ai_chat', schema: RESPONSE_SCHEMA },
    maxOutputTokens: ANSWER_TOKENS,
    papers
  }
}

/**
 * Turns a model answer into the text for the user, the keyword searches it asks for, the
 * papers it singles out ({doi, explanation}, among the publications listed in the request;
 * those of the given found publications apart as `found`), and the valid actions ({type,
 * value}). Text of models that ignore the requested format counts as answer only.
 */
export function parseChatAnswer(answerText, listedPublications, foundPublications = []) {
  let answer
  try {
    answer = parseJsonAnswer(answerText)
  } catch {
    answer = { answer: answerText }
  }
  const text = String(answer.answer ?? '').trim()
  const searches = (Array.isArray(answer.searches) ? answer.searches : [])
    .map((query) =>
      String(query ?? '')
        .trim()
        .slice(0, SEARCH_QUERY_MAX_LENGTH)
    )
    .filter(Boolean)
  if (!text && !searches.length) {
    throw new LlmError('invalid-response', 'The model gave an empty answer.')
  }

  const papers = new Map()
  for (const paper of Array.isArray(answer.papers) ? answer.papers : []) {
    const publication = listedPublications[Number(paper?.id) - 1]
    if (publication && !papers.has(publication)) {
      papers.set(publication, normalizeExplanation(paper.reason))
    }
  }
  const singledOut = (isFound) =>
    [...papers]
      .filter(([publication]) => foundPublications.includes(publication) === isFound)
      .map(([{ doi }, explanation]) => ({ doi, explanation }))
  const actions = Array.isArray(answer.actions) ? answer.actions : []
  return {
    answer: text,
    searches: [...new Set(searches)].slice(0, SEARCH_QUERIES_PER_ANSWER),
    papers: singledOut(false),
    found: singledOut(true),
    actions: actions
      .filter((action) => ACTION_TYPES.includes(action?.type))
      .map(({ type, value }) => ({ type, value: String(value ?? '') }))
  }
}

/** Reads the answer text from a model answer that is still being written. */
export function parsePartialChatAnswer(answerText) {
  return answerText.trimStart().startsWith('{')
    ? readPartialJsonString(answerText, 'answer')
    : answerText
}
