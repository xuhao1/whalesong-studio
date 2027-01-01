# Native Gemini Cloud speech (opt-in)

Native speech is a new provider, not an automatic migration. Existing providers and new installations keep their current defaults. It requires Node.js 22.13+ with `node:sqlite` (offline verification used Node.js 24). No keys, service accounts, project IDs, activation receipts or machine-specific paths ship with this integration.

## Configure your own account

1. In your own Google Cloud project, enable the Vertex AI service, billing and the required IAM permission to invoke the model.
2. Configure **Application Default Credentials** using the Google-supported method appropriate for your installation: workload identity, `GOOGLE_APPLICATION_CREDENTIALS` pointing to your own credential file outside this checkout, or `gcloud auth application-default login`. Do not paste credentials into Whalesong settings or commit them.
3. Select Gemini and explicitly enable native Cloud in Whalesong's speech settings. Supply your project ID. The settings shape is:

```json
{
  "tts": {
    "provider": "gemini",
    "nativeCloud": {
      "enabled": true,
      "projectId": "your-cloud-project",
      "location": "global",
      "model": "gemini-3.8-flash-tts",
      "rpm": 8
    },
    "narratorVoice": "Kore"
  }
}
```

These are settings of the current user, managed by `SettingsStore`; no other application's activation file or database is consulted. Enabling/disabling applies on the next operation without a restart. A clean installation initializes its own journal without any legacy receipt. The optional model field accepts only the verified frozen 3.8 schema; other model/location values fail closed, rather than guessing compatibility. ADC loading is lazy and server-only. Checking credential availability may contact Google's authentication service but never synthesizes speech.

## Preview, then explicitly generate

Preview is pure compilation/cache inspection: it returns the exact source text, exact synthesis text, resolved voice, style, provenance, warnings and recipe identity, with zero synthesis calls. Style is emitted in `speechMetadata.style`, never wrapped around or substituted into the text. Only the stock voice catalog is accepted. Project defaults, character/narrator instructions and line inherit/append/replace delivery resolve through the same compiler. Local pitch is excluded from the paid recipe identity.

A paid line operation binds an explicit intent ID, expected saved revision, expected recipe key and mode (`reuse-or-generate` or `new-take`). A repeated identical intent cannot send twice. A different payload under the same intent conflicts. New takes are candidates; they do not silently replace the selected take. Selection and delivery edits use compare-and-swap checks under the existing script lock. Chapter generation fills only previewed gaps and never automatically replaces historical recordings. Native opt-in disables the old generic synthesis dispatcher for Gemini: use the explicit native controls, including auditions and interactive play.

### Server exports / RPC adapter contract

- `speech/runtime.mjs`: `speechStatus(core, runtime?, {checkCredentials?})`.
- `speech/studio.mjs`: `previewLineSpeech`, `preflightChapterSpeech`, `generateLineSpeech`, `generateChapterSpeech`, `listLineTakes`, `selectLineTake`, `saveLineDelivery`.
- `speech/audition.mjs`: `previewAudition`, `nativeAudition` (text plus character or stock voice; explicit generation intent).
- `pipelines/play.ts`: `previewPlaySpeech` returns nested `{recipe, revision, reusable, providerCalls}`; a generating `voicePlayLine` call must supply `intentId`, `expectedRevision` and `expectedRecipeKey`. Dialogue and narration selections persist immutable raw assets and scoped journal proof. Calling without an intent may only replay an already selected, verified recording; it never prepares or generates a replacement.
- `audiblePlaySession(core, runtime, canonicalSession, {signal?, viewOnly?: true})` is the read/get DTO helper. It verifies current source/delivery, operation scope, selection and raw hashes even at zero pitch, then resolves the current local pitch without modifying canonical raw pointers. In view-only mode stale/unproven audio is omitted, never silently regenerated. A response completed after a source/selection change remains an immutable candidate and is not attached to newer text.

Host adapters must first pass their ordinary project-open/authorization gate, then pass that runtime. Never expose transport injection, raw credentials, arbitrary URLs or unrestricted artifact paths through RPC. The core resolves the effective settings for each call. Public readers receive an audible projection, not private speech provenance DTOs.

## Durable safety policy

The private `native-speech` folder beside the current user's settings contains a SQLite WAL journal, initialization marker and immutable WAV recordings. Keep the **whole folder** in backups; do not delete it to clear an error or reset quota. A missing journal after initialization fails closed. Uncertainty after dispatch survives restart and blocks further uncached synthesis for that installation. There is no automatic retry, redirect, legacy bridge fallback or daily cap. Authentication/pre-send failure is distinguished from a possibly billed response/network failure.

One journal enforces concurrency **1**, at most **8 requests per rolling minute**, and a **7.5-second** start gap by default. RPM can be reduced to 1–8, never increased above 8. Quota state and transmissions survive separate connections/processes and restart. A validated immutable response can finish local publication after a crash without retransmission. HTTP bodies, WAV shape, byte limits, hashes and immutable publication are checked before reuse. Expired send leases become uncertain, never resubmitted. Do not remove an uncertainty fence without independently establishing the provider outcome; this PR intentionally offers no guess-based reset button.

**Native generation for sealed books is not supported yet.** Line/chapter generation, native auditions and interactive native synthesis reject sealed projects before preparing a journal intent, acquiring credentials or sending a request. Free previews, existing playback and local pitch are not disabled by this guard; dictionary authoring is likewise unaffected. Book-key-encrypted speech storage would be required before lifting this restriction.

Journal/recordings contain private source text and audio outside individual book encryption. Treat the application state folder as sensitive, restrict access and include it in the user's own encrypted backup policy. This feature does not claim the journal is encrypted by a sealed book's key. On Windows use a private user-owned directory with restrictive ACLs; POSIX mode checks cannot establish Windows ACL security.

## Optional legacy import — separate explicit offline action

Fresh users do **not** need this. Stop every legacy dispatcher first. Supply your own authorized, consistent bridge/quota snapshots; never point at a running service database. Import only recognizes the documented old schemas and preserves completed bytes, attempt history and unresolved uncertainty fences. It never enables native generation or reads any default external path.

From a source checkout:

```sh
node src/core/speech/migrate.mjs --bridge ./snapshots/bridge.sqlite --quota ./snapshots/quota.sqlite --state ./private-state/native-speech --confirm-quiesced
```

Use the same private state directory the current user's settings will use. The importer reads private copies so SQLite WAL bookkeeping does not write the supplied snapshots. No bridge is started and no synthesis/authentication request is made. Keep snapshots and the imported journal for audit; imported unresolved work remains fenced.

## Verification boundary

The contribution tests use synthetic projects, fake authentication and a fake HTTPS transport, real SQLite transactions and filesystem publication. They cover exact request bodies, one-shot dispatch, malformed responses, rolling admission, restart recovery, immutable reuse, migration, saved/draft revision conflicts and native audition pitch proof. No paid Google request, live account, live profile or author book was used. Model availability, IAM setup, billing outcome, real-voice quality, Windows ACLs and macOS/Windows runtime behavior remain unverified here. See [local pitch](local-pitch.md) for the independent local DSP setup and limits.
