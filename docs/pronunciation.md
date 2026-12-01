# Pronunciation dictionary (PR 2; depends on native speech PR 1)

The Bible owns `bible/pronunciation.json`, independently of the translation glossary. All reads and atomic writes use `Project.files`, including encryption; mutations share the project dictionary mutex. Missing data is empty, but invalid JSON/schema is an explicit error, never a permissive reset.

## Editorial control

Entries are candidate, active, ignored or archived. Only owner commands approve readings, select defaults, choose an exact occurrence or undo Ignore. Commands compare `expectedEditorialRevision` (and optionally dictionary revision); option `contentDigest` also fences approval against unseen content changes. Agent proposals retain bounded evidence and proposed alternatives without advancing owner editorial revisions. Unseen suggestions survive owner saves based on older drafts. Ignored/archived decisions are not automatically reopened.

For example, an invented written term **Zyrr** may have approved reading **Zeerr**. The written words remain Zyrr in manuscripts, scripts, previews and provider input. A reading is not a spelling alias.

## Sources and roles

Source references have an explicit type, stable entity/chapter/line ID, digest and exact UTF-16 span. No caller filesystem paths or speaker-name fallback resolve source identity. A linked character is the *mentioned entity*, not the owner of the voice speaking the line. Narrators and other characters therefore use the same applicable reading when they actually say the word. Entity-only rules require exact mention bindings; being the speaker is not such a binding.

Saved manuscript, chapter plan, Bible names/aliases, script lines and interactive utterances trigger conservative local discovery. English commonness is suppression evidence only: capitalization is not rarity, familiar compounds/contractions are suppressed, and unassessed scripts are not guessed. The separately licensed public frequency data and its provenance are included beside the module. Discovery never rewrites text or invents a reading. Rename discovers a candidate spelling; merge repoints typed links without approving anything; deletion retains visible orphan warnings.

Crew roles receive one short policy plus query/suggest tools, not a scan of the full work prompt. A literal query is at most 160 characters and returns at most twelve exact anchors. Optional pronunciation proposals in normal hand-ins are buffered alongside sources actually saved by the job. The entire successful job publishes them after all primary saves; failed/cancelled jobs discard the buffer. Discovery maintenance failures are recorded for review without undoing a successful primary save.

## Speech and existing recordings

Only matched, effective approved directives affect speech identity. Editorial notes, dictionary/entry IDs, evidence and revision counters do not. An empty projection returns the exact original recipe object. Nonempty guidance appends to Gemini `speechMetadata.style`; source/synthesis text is never respelled. Private audit snapshots stay separate from request identity. Identical intent retries retain the original immutable recording snapshot, including metadata-only dictionary edits.

Unsupported adapter/model matches fail closed before provider transmission or credential/gate waits. Supported legacy instruction channels also retain exact text and revalidate immediately before transmission; a provider lacking the verified instruction channel must not silently ignore guidance. Existing recordings remain playable and usable for local pitch. New dictionary guidance does not automatically buy replacement takes. Private Studio views compare current directives against the *recorded* snapshot and can mark recordings current, historical, unknown or requiring review. Public reader exports must explicitly whitelist fields and exclude dictionary/evidence/guidance snapshots.

Native chapter jobs accept only an explicitly previewed subset of unrecorded ready lines. The whole submitted subset is validated before the first credential/reservation/send. Already recorded and blocked lines are not silently regenerated. A deliberate per-line New take remains available.

## Dictionary option samples

Preview speaks the actual written term (or an explicitly registered written form), not its read-as value. It can audition one proposed option from a full visible draft without saving or approving it. The exact text, selected option, semantic draft, voice, expected revision and recipe are bound to an explicit intent. Initial reuse and deliberate new-take modes are distinct; an uncertain outcome retains the exact intent/mode and is never automatically replayed as a fresh purchase.

Samples are immutable candidates under `assets/audio/pronunciations/`; they do not change the canonical default, cast, profile sample, pitch proof or selected script take. Returned history identifies the original recording operation and snapshot, including free reuse. Late setting changes retain the captured old-request candidate without attaching it as current.

Native generation for sealed books is intentionally unsupported until the speech journal is encrypted with the book key. Dictionary authoring, reads, previews, playback and local pitch are not globally disabled. The generation fence runs before native preparation, credential waiting or journal intent creation.

## Verification

All regression fixtures are synthetic temporary projects. Tests use fake transport/auth only: no provider calls, ADC, credentials, live application, user books, release builds or publication. The suite covers owner CAS, evidence preservation, encrypted storage, whole-job success/failure, exact anchors, voice-independent matching, no-match identity, request metadata, unsupported adapters, sample retry/new-take/uncertainty, frozen provenance and sealed generation rejection.

## Vocabulary attribution (CC BY-SA 4.0)

Derived from the first 30,000 ranked tokens of Hermit Dave’s FrequencyWords English 2018 list (OpenSubtitles2018 corpus). This is a conservative commonness signal, not a pronunciation dictionary.

Source: https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018/en/en_50k.txt

Source SHA-256: 5351ff405b1126ef555791dd4d9798a48e3e9a501a9fc481a9da957752cfb458

Content license: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0). This derived vocabulary is distributed under the same license. Source project: https://github.com/hermitdave/FrequencyWords . Corpus: https://opus.nlpl.eu/OpenSubtitles2018.php . License: https://creativecommons.org/licenses/by-sa/4.0/ . Legal code: https://creativecommons.org/licenses/by-sa/4.0/legalcode . Changes: retained the first 30,000 ranked tokens and omitted corpus counts; no other data modifications.
