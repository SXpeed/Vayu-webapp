# Meetings

Record a meeting (or upload a recording, or type it). While recording, audio
is saved and transcribed every 3 minutes (live text, nothing lost if the tab
closes). Then: a summary for its type (Reporting, Brainstorm, Brief, Notes),
action items (tick off, add to Tasks), who said what (AI, from the words;
rename speakers), questions about one meeting or all of them, translation, and
sharing (share sheet, WhatsApp, email to attendees, print/PDF).

Code: `frontend/meetings.ts` (server), `frontend/meetingRules.ts` (checks + AI
instructions), `frontend/views/MeetingsView.tsx` + `frontend/views/meetings/` (screens).

## Who gets it

1. **Per organization:** off by default. In admin.ateliersupport.com → the
   organization → *Plan and limits* → **Turn Meetings on** (an audited override).
   A plan can also include it: the plan editor shows a *Meetings* module.
   It takes effect within a minute.
2. **Per role, inside the app:** Admin → Roles → *Meetings*:
   **None** (hidden), **Read** (see meetings), **Record** (add, edit, delete, run AI).
   Admins always have Record. Staff starts at None.

## Choosing the AI

**Pick a model without a release:** admin.ateliersupport.com → **AI models**. There are four jobs: Ask AI,
meeting summaries, other meeting work, and speech to text. The list, the prices and what each model can do
are read live from the AI service. Ask AI only offers models that can use tools and see photos. A new model
has to answer a small test before it is saved; every organization gets it within a minute, and the change is
in the audit log. Owners and admins can change it, support can only look. "Back to the default" returns to
the settings below. What people ask goes to the company behind the model, so check its privacy terms first.
Code: `frontend/platform/aiSettings.ts`, `frontend/aiModels.ts`, `frontend/admin/AiPanel.tsx`.

**The defaults** are set in `wrangler.jsonc`: OpenRouter (`https://openrouter.ai/api/v1`), with the models in
the table. The key is an OpenRouter key: `wrangler secret put MEETING_AI_KEY` (prod), `MEETING_AI_KEY=` in
`frontend/.dev.vars` (local).

Any OpenAI-compatible service works. Set these on the API Worker:

| Setting | What |
|---|---|
| `MEETING_AI_URL` | Base URL, e.g. `https://api.openai.com/v1` or `https://api.anthropic.com/v1` |
| `MEETING_AI_KEY` | Secret: `wrangler secret put MEETING_AI_KEY` |
| `MEETING_TEXT_MODEL` | Model for translation, speakers, questions and Ask AI |
| `MEETING_SUMMARY_MODEL` | Optional: model for summaries and action items (else `MEETING_TEXT_MODEL`); `anthropic/claude-sonnet-5.5`, about 3.4¢ per meeting-hour |
| `MEETING_TRANSCRIBE_MODEL` | Speech-to-text model |
| `MEETING_TRANSCRIBE_URL`, `MEETING_TRANSCRIBE_KEY` | Optional: speech-to-text from a different service (e.g. Claude for text, which has no speech-to-text) |

Until they are set, meetings still record and save; the AI buttons say AI isn't set up.

## Ask AI

Server: `frontend/assistant.ts`, `assistantData.ts` (lookups), `assistantSheets.ts` (Excel), `assistantChats.ts`
(saved chats). Screen: `views/AssistantView.tsx` and `views/assistant/`.

It uses the same settings and switches as Meetings: it shows when Meetings is on and the role has Meetings at
Read. It only reads: it can't change anything in the app. Every lookup works only if the role can read that
section, and cost prices are never sent.

- **Photos:** up to 4 with a question (button, paste or drop), made smaller on the device first. "Which of our
  artworks is this?" sends the AI small photos of the inventory to compare: 40 at a time, 80 a question. In a
  larger gallery, naming the artist or medium narrows the search. The saved chat keeps a small copy of each photo.
- **Showing artworks:** "show me Dawn" puts its photo under the answer; a tap opens the piece. Up to 12 an answer.
  Pieces with no Inventory ID work too. A piece the answer names by its Inventory ID is also shown.
- **Excel sheets:** sales, sales totals, inventory, contacts, inquiries, bills, attendance, payment links and
  tasks, or any table it writes itself. The saved chat keeps only what was asked for, so each download is made
  fresh from today's data, for what that person may see. Up to 10,000 rows (`services/xlsx.ts`, no package).
- **Speaking:** the words show while the person talks, with each correction crossed out beside the new word.
  Chrome and Edge on a computer use the browser's own speech service for the live words; everywhere else the
  recording so far goes to the speech-to-text model every 2.5 seconds, so a spoken question costs a little more
  there. The question itself always uses the speech-to-text model.
- **Limits:** 30 questions a minute per person, shared with the AI in Meetings; live words count separately.

## Limits

- Recordings: up to 4 hours, in 3-minute parts (~1 MB each at 32 kbps). Uploaded
  files over 25 MB are decoded in the browser and split into 10-minute WAV parts
  (a phone may run out of memory on files several hours long).
- 500 meetings per workspace. AI calls share the "costly" rate limit (30 a minute per person).
- Asking across meetings reads the 6 meetings whose words best match the question.
- "Who said what" guesses from the words (names used, replies), not from voices.
- No per-org monthly AI allowance yet: usage is only capped by the rate limit.
