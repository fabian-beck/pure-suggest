import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useAiChat } from '@/composables/useAiChat.js'
import { useAuthorStore } from '@/stores/author.js'
import { useLlmStore } from '@/stores/llm.js'
import { useSessionStore } from '@/stores/session.js'

const appState = vi.hoisted(() => ({
  updateScores: vi.fn(),
  updateSuggestions: vi.fn(),
  addPublicationsAndUpdate: vi.fn()
}))
// Results of keyword searches by query
const searchResults = vi.hoisted(() => ({}))

vi.mock('@/composables/useAppState.js', () => ({ useAppState: () => appState }))
vi.mock('@/core/PublicationSearch.js', () => ({
  default: class {
    constructor(query) {
      this.query = query
    }

    async execute() {
      return { results: searchResults[this.query] ?? [], type: 'search' }
    }
  }
}))

const publication = (doi) => ({ doi, title: `Paper ${doi}`, year: 2021, score: 1 })

const answer = (text, ...actions) => ({
  text: JSON.stringify({
    answer: text,
    actions: actions.map(([type, value]) => ({ type, value }))
  })
})

describe('useAiChat', () => {
  let sessionStore
  let llmStore
  let chat

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    sessionStore = useSessionStore()
    llmStore = useLlmStore()
    llmStore.settings.mode = 'browser'
    llmStore.modelId = 'onnx-community/gemma-4-E2B-it-ONNX'
    vi.spyOn(llmStore, 'refreshModels').mockResolvedValue()
    vi.spyOn(llmStore, 'generate')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    Object.values(appState).forEach((mock) => mock.mockReset())
    appState.addPublicationsAndUpdate.mockImplementation(async (dois) => {
      sessionStore.selectedPublications.push(...dois.map(publication))
    })
    Object.keys(searchResults).forEach((query) => delete searchResults[query])
    sessionStore.selectedPublications = [publication('seed')]
    sessionStore.suggestion = { totalSuggestions: 50, publications: [publication('a')] }
    sessionStore.sessionName = 'My session'
    sessionStore.excludedPublicationsDois = ['x', 'y']
    useAuthorStore().selectedPublicationsAuthors = [{ name: 'Doe, Jane', count: 1 }]
    chat = useAiChat()
  })

  it('answers questions on the session, showing the answer while it is written', async () => {
    const written = []
    llmStore.generate.mockImplementation(async (request, onStatus) => {
      onStatus({ phase: 'load' })
      onStatus({ phase: 'generate', text: '{"answer":"One paper is sel', reasoning: '' })
      written.push(sessionStore.aiChatMessages.at(-1).text)
      return answer('One paper is selected.')
    })

    await chat.sendChatMessage('How many papers are selected?')

    const [request] = llmStore.generate.mock.calls[0]
    expect(request.messages[0].content).toContain('"title":"Paper seed"')
    expect(request.messages[0].content).toContain('"sessionName":"My session"')
    expect(request.messages[0].content).toContain('"excluded":2')
    expect(request.messages[0].content).toContain(
      '"mainAuthors":[{"name":"Doe, Jane","selectedPapers":1}]'
    )
    expect(request.messages.at(-1)).toEqual({
      role: 'user',
      content: 'How many papers are selected?'
    })
    expect(written).toEqual(['One paper is sel'])
    expect(sessionStore.aiChatMessages).toEqual([
      { role: 'user', text: 'How many papers are selected?' },
      {
        role: 'assistant',
        text: 'One paper is selected.',
        searches: [],
        added: [],
        papers: [],
        actions: [],
        isWriting: false
      }
    ])

    llmStore.generate.mockResolvedValue(answer('And one is suggested.'))
    await chat.sendChatMessage('And suggested?')

    // Follow-up questions build on the conversation
    expect(llmStore.generate.mock.calls[1][0].messages.slice(1).map(({ role }) => role)).toEqual([
      'user',
      'assistant',
      'user'
    ])
  })

  it('sets keywords and filters the model asks for and describes the changes', async () => {
    sessionStore.filter.isActive = false
    llmStore.generate.mockResolvedValue(
      answer(
        'I set keywords and filters.',
        ['setKeywords', 'visual|vis, network'],
        ['setFilterText', 'survey'],
        ['setFilterYears', '2015-'],
        ['setFilterTags', 'isSurvey, isNew, unknownTag']
      )
    )

    await chat.sendChatMessage('Focus on visualization surveys since 2015.')

    expect(sessionStore.boostKeywordString).toBe('VISUAL|VIS, NETWORK')
    expect(appState.updateScores).toHaveBeenCalled()
    expect(sessionStore.filter).toMatchObject({
      string: 'survey',
      yearStart: '2015',
      yearEnd: '',
      tags: ['isSurvey', 'isNew'],
      isActive: true
    })
    expect(sessionStore.aiChatMessages.at(-1).actions.map((action) => action.label)).toEqual([
      'Keywords set to VISUAL|VIS, NETWORK',
      'Filter set: text “survey”',
      'Filter set: years 2015–',
      'Filter set: literature survey or new'
    ])
  })

  it('understands single years and removals, and skips changes it cannot interpret', async () => {
    sessionStore.setBoostKeywordString('old')
    sessionStore.filter.string = 'old'
    llmStore.generate.mockResolvedValue(
      answer(
        'Done.',
        ['setFilterYears', '2020'],
        ['setFilterYears', 'recent ones'],
        ['setKeywords', ''],
        ['setFilterText', '']
      )
    )

    await chat.sendChatMessage('Only 2020, no keywords.')

    expect(sessionStore.filter).toMatchObject({ yearStart: '2020', yearEnd: '2020', string: '' })
    expect(sessionStore.boostKeywordString).toBe('')
    expect(sessionStore.aiChatMessages.at(-1).actions.map((action) => action.label)).toEqual([
      'Filter set: years 2020–2020',
      'Keywords removed',
      'Text filter removed'
    ])
  })

  it('undoes the changes of an answer', async () => {
    sessionStore.setBoostKeywordString('citation')
    sessionStore.filter.string = 'network'
    sessionStore.filter.tags = ['isNew']
    llmStore.generate.mockResolvedValue(
      answer('Cleared.', ['clearFilters', ''], ['setKeywords', 'survey'])
    )

    await chat.sendChatMessage('Start over with surveys.')
    expect(sessionStore.filter).toMatchObject({ string: '', tags: [] })
    expect(sessionStore.boostKeywordString).toBe('SURVEY')

    const message = sessionStore.aiChatMessages.at(-1)
    chat.undoActions(message)

    expect(sessionStore.filter).toMatchObject({ string: 'network', tags: ['isNew'] })
    expect(sessionStore.filter.matches).toBeTypeOf('function')
    expect(sessionStore.boostKeywordString).toBe('CITATION')
    expect(message.undo).toBeNull()
    expect(message.isUndone).toBe(true)
  })

  it('marks the papers an answer singles out as AI recommended, in both lists', async () => {
    sessionStore.selectedPublications.push(publication('seed-2'))
    sessionStore.selectedPublications[0].isAiRecommended = 'Marked earlier.'
    llmStore.generate.mockResolvedValue({
      text: JSON.stringify({
        answer: 'Two papers are about evaluation.',
        papers: [
          { id: 2, reason: 'Evaluates a tool.' },
          { id: 3, reason: 'Reports a user study.' }
        ],
        actions: []
      })
    })

    await chat.sendChatMessage('Which papers are about evaluation?')

    // The marks stand for the latest answer only
    expect(sessionStore.publications.map((marked) => marked.isAiRecommended)).toEqual([
      false,
      'Evaluates a tool.',
      'Reports a user study.'
    ])
    expect(sessionStore.filter.tags).toEqual(['isAiRecommended'])
    const message = sessionStore.aiChatMessages.at(-1)
    expect(message.papers).toEqual([
      {
        doi: 'seed-2',
        title: 'Paper seed-2',
        authorShort: undefined,
        year: 2021,
        explanation: 'Evaluates a tool.'
      },
      {
        doi: 'a',
        title: 'Paper a',
        authorShort: undefined,
        year: 2021,
        explanation: 'Reports a user study.'
      }
    ])

    // A follow-up question can refer to the marked papers ("these")
    llmStore.generate.mockResolvedValue(answer('Here are the references.'))
    await chat.sendChatMessage('Give me references for these.')
    const followUp = llmStore.generate.mock.calls[1][0].messages
    expect(JSON.parse(followUp.at(-2).content).papers).toEqual([
      { id: 2, reason: 'Evaluates a tool.' },
      { id: 3, reason: 'Reports a user study.' }
    ])
    expect(followUp[0].content).toContain('"aiRecommended":"Evaluates a tool."')

    chat.undoActions(message)

    expect(sessionStore.publications.map((marked) => marked.isAiRecommended)).toEqual([
      'Marked earlier.',
      false,
      false
    ])
    expect(sessionStore.filter.tags).toEqual([])
  })

  describe('keyword search', () => {
    const reply = (fields) => ({
      text: JSON.stringify({ answer: '', searches: [], papers: [], actions: [], ...fields })
    })
    const context = (call) =>
      JSON.parse(llmStore.generate.mock.calls[call][0].messages[0].content.split('data:\n')[1])

    beforeEach(() => {
      sessionStore.selectedPublications = []
      sessionStore.suggestion = null
      sessionStore.excludedPublicationsDois = ['excluded']
    })

    it('searches for a topic from scratch and selects the fitting results', async () => {
      searchResults['citation network visualization'] = [
        publication('f1'),
        publication('excluded'),
        { doi: 'unloaded' },
        publication('f2')
      ]
      searchResults['literature exploration tool'] = [publication('f2'), publication('f3')]
      llmStore.generate
        .mockResolvedValueOnce(
          reply({
            answer: 'Looking for tools.',
            searches: ['citation network visualization', 'literature exploration tool']
          })
        )
        .mockResolvedValueOnce(
          reply({
            answer: 'I added two papers on citation-based literature tools.',
            papers: [
              { id: 3, reason: 'A widely used tool.' },
              { id: 1, reason: 'Surveys the field.' }
            ]
          })
        )

      await chat.sendChatMessage('Tools for exploring literature through citations')

      // The model gets the results that are new to the session and decides on them
      expect(context(0)).toMatchObject({ search: { queriesRun: [], queriesLeft: 6 } })
      expect(context(1).search.queriesLeft).toBe(4)
      expect(context(1).foundPapers.map(({ id, doi }) => [id, doi])).toEqual([
        [1, 'f1'],
        [2, 'f2'],
        [3, 'f3']
      ])
      expect(appState.addPublicationsAndUpdate).toHaveBeenCalledWith(['f3', 'f1'])
      expect(sessionStore.selectedPublications.map((selected) => selected.isAiRecommended)).toEqual(
        ['A widely used tool.', 'Surveys the field.']
      )
      const message = sessionStore.aiChatMessages.at(-1)
      expect(message).toMatchObject({
        text: 'I added two papers on citation-based literature tools.',
        searches: [
          { queries: ['citation network visualization', 'literature exploration tool'], count: 3 }
        ],
        added: [
          { doi: 'f3', title: 'Paper f3', explanation: 'A widely used tool.' },
          { doi: 'f1', title: 'Paper f1', explanation: 'Surveys the field.' }
        ],
        papers: [],
        isWriting: false
      })

      // Later answers know the added papers as those of this answer
      llmStore.generate.mockResolvedValueOnce(answer('They are both about tools.'))
      await chat.sendChatMessage('What do these have in common?')
      const followUp = llmStore.generate.mock.calls[2][0].messages
      expect(JSON.parse(followUp.at(-2).content).papers.map(({ id }) => id)).toEqual([1, 2])

      await chat.undoActions(message)

      expect(sessionStore.selectedPublications).toEqual([])
      expect(appState.updateSuggestions).toHaveBeenCalled()
      expect(message.isUndone).toBe(true)
    })

    it('lets the model refine its search, up to a limit', async () => {
      searchResults.a1 = [publication('f1')]
      llmStore.generate
        .mockResolvedValueOnce(reply({ searches: ['a1', 'a2', 'a3'] }))
        .mockResolvedValueOnce(reply({ searches: ['b1', 'b2', 'b3'] }))
        .mockResolvedValueOnce(reply({ answer: 'Nothing suitable.', searches: ['c1'] }))

      await chat.sendChatMessage('Find papers on a rare topic.')

      expect(llmStore.generate).toHaveBeenCalledTimes(3)
      expect(context(2).search).toEqual({
        queriesRun: ['a1', 'a2', 'a3', 'b1', 'b2', 'b3'],
        queriesLeft: 0
      })
      expect(sessionStore.aiChatMessages.at(-1)).toMatchObject({
        text: 'Nothing suitable.',
        searches: [
          { queries: ['a1', 'a2', 'a3'], count: 1 },
          { queries: ['b1', 'b2', 'b3'], count: 0 }
        ],
        added: []
      })
      expect(sessionStore.aiChatMessages.at(-1).undo).toBeUndefined()
      expect(appState.addPublicationsAndUpdate).not.toHaveBeenCalled()
    })

    it('ends the search when the user stops the answer', async () => {
      llmStore.generate.mockImplementationOnce(async () => {
        chat.stopAnswer()
        return reply({ searches: ['a1'] })
      })

      await chat.sendChatMessage('Find papers.')

      expect(llmStore.generate).toHaveBeenCalledTimes(1)
      expect(sessionStore.aiChatMessages.at(-1)).toMatchObject({
        isStopped: true,
        isWriting: false
      })
    })
  })

  it('leaves earlier marks alone when an answer singles out no papers', async () => {
    sessionStore.selectedPublications[0].isAiRecommended = 'Marked earlier.'
    llmStore.generate.mockResolvedValue(answer('Your session has one selected paper.'))

    await chat.sendChatMessage('How many?')

    expect(sessionStore.selectedPublications[0].isAiRecommended).toBe('Marked earlier.')
    expect(sessionStore.aiChatMessages.at(-1).undo).toBeUndefined()
  })

  it('keeps the conversation usable when the answer is stopped or fails', async () => {
    llmStore.generate.mockImplementation(
      ({ signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener('abort', () =>
            reject(Object.assign(new Error('cancelled'), { code: 'aborted' }))
          )
        })
    )
    const sending = chat.sendChatMessage('A long question')
    await vi.waitFor(() => expect(llmStore.generate).toHaveBeenCalled())
    chat.stopAnswer()
    await sending
    expect(sessionStore.aiChatMessages.at(-1)).toMatchObject({ isStopped: true, isWriting: false })

    llmStore.generate.mockRejectedValue(new Error('Server unavailable.'))
    await chat.sendChatMessage('Again')
    expect(sessionStore.aiChatMessages.at(-1)).toMatchObject({
      error: 'Server unavailable.',
      isWriting: false
    })
  })

  it('is reset together with the session', async () => {
    llmStore.generate.mockResolvedValue(answer('Hello.'))
    await chat.sendChatMessage('Hi')

    sessionStore.clear()

    expect(sessionStore.aiChatMessages).toEqual([])
  })
})
