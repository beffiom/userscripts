Technical Specification: langdeck-gen — Offline Multimedia Frequency & Cloze Deck Generator


1. Overview & Purpose

langdeck-gen.py is a single-file, deterministic Python CLI pipeline that generates frequency-ordered, categorized multimedia Markdown flashcard decks compatible with repeater (and plain-text spaced-repetition workflows). Targeting French (fr), Brazilian Portuguese (pt-BR), and Mexican Spanish (es-MX, with es-AR fallback), it produces a complete 16-deck, ~5,240-card progression combining a ~697-card "Minimum Viable Comprehension" base curriculum (01–12), 4,500 frequency-tiered Clozemaster-style sentence drills (13–15), and a ~40-card high-friction minimal-pair contrast deck (16), backed by local pronunciation audio and noun thumbnail assets.

2. User-Configurable Constants & Static Structures (Top-of-File Block)

All user-tunable parameters and static pedagogical templates reside in a documented configuration block at the top of langdeck-gen.py (overridable via argparse CLI flags):
python
TARGET_LANG = "fr"                  # Options: "fr", "pt", "es"
OUTPUT_DIR = Path("./decks")        # Root output directory (creates ./decks/<lang>/)
DATA_DIR = Path("./corpora")        # Directory holding Tatoeba/ManyThings TSVs & Kaikki JSONL dumps
CACHE_DB = Path("./cache/state.db") # SQLite state & enrichment cache for resumability

# Regional Voice & Dialect Preferences
VOICE_MAP = {
    "fr": ["fr-FR-HenriNeural", "fr-FR-DeniseNeural"],
    "pt": ["pt-BR-AntonioNeural", "pt-BR-FranciscaNeural"],
    "es": ["es-MX-JorgeNeural", "es-MX-DaliaNeural", "es-AR-TomasNeural"], # MX primary, AR fallback
}

# Base Curriculum Quotas (~697 cards across 12 foundational decks)
CATEGORY_QUOTAS = {
    "00_phonology_ipa": 35,
    "01_pronouns_determiners": 35,
    "02_question_words_negation": 15,
    "03_sentence_constructions": 20,
    "04_verbs_core": 150,
    "05_prepositions": 30,
    "06_connectors_lead_words": 45,
    "07_adjectives_adverbs": 100,
    "08_time_calendar": 35,
    "09_numbers_quantifiers": 30,
    "10_body_parts": 25,
    "11_nouns_concrete": 500,
    "12_colors": 12,
}

# Tiered Clozemaster Deck Quotas (4,500 cards across 3 Zipf frequency bands, sorted easiest -> hardest)
CLOZE_TIERS = {
    "13_cloze_beginner":     {"count": 1500, "min_zipf": 5.00, "max_zipf": 6.50},
    "14_cloze_intermediate": {"count": 1500, "min_zipf": 4.00, "max_zipf": 4.99},
    "15_cloze_advanced":     {"count": 1500, "min_zipf": 3.00, "max_zipf": 3.99},
}
MAX_CLOZE_PER_LEMMA = 2             # Prevent repetitive clozing of the same root word
GENERATE_CLOZE_AUDIO = True         # Synthesize edge-tts audio for cloze & trap sentences

# Performance & Network Guardrails
MAX_SENTENCE_WORDS = 12             # Reject verbose Tatoeba examples
MIN_SENTENCE_WORDS = 4              # Reject trivial 1-2 word fragments
TTS_CONCURRENCY = 8                 # Max async workers for edge-tts
IMAGE_REQUEST_DELAY_SEC = 0.5       # Polite rate-limit delay for Wikimedia Commons
USER_AGENT = "LangDeckGen/1.0 (https://localhost; educational-cli)"
Use code with caution.

Static Struct Schema for 03_sentence_constructions & 16_grammar_traps

Both syntactic skeletons (03) and binary grammar traps (16) are defined as static, deterministic tuples per language so every card has unambiguous contrast and zero false positives:
python
# Format: (cloze_sentence, english_translation, contrast_hint)
GRAMMAR_TRAPS = {
    "fr": [
        ("Je [sais] parler français, mais je ne [connais] pas bien Paris.",
         "I know how to speak French, but I don't know Paris well.",
         "Trap: savoir (skill/fact) vs. connaître (familiarity with place/person)"),
        # ... (~40 curated minimal-pair entries covering savoir/connaître, c'est/il est,
        #      depuis/pendant/il y a, passé composé/imparfait, direct vs. indirect pronouns)
    ],
    "pt": [
        ("Comprei este presente [para] você, mas paguei caro [por] ele.",
         "I bought this gift for you, but I paid a lot for it.",
         "Trap: para (recipient/destination) vs. por (exchange/cause/route)"),
        # ... (~40 entries covering por/para, ser/estar/ficar, saber/conhecer,
        #      ter/haver, pretérito perfeito/imperfeito)
    ],
    "es": [
        ("Compré este regalo [para] ti, pero pagué demasiado [por] él.",
         "I bought this gift for you, but I paid too much for it.",
         "Trap: para (recipient/goal) vs. por (exchange/price/cause)"),
        # ... (~40 entries covering por/para, ser/estar, saber/conocer,
        #      pretérito/imperfecto, gustar-type constructions & lo/le pronouns)
    ],
}
Use code with caution.

# Card Examples
• 1. Phonology IPA (00)
Q: **Sound: `/y/`** *(Close front rounded vowel)*
![Tongue & Lip Posture](media/ipa_close_front_rounded.png)
[🔊 Isolated Sound](media/ipa_y.ogg)
A: **Example: *tu*** ("you") — `[ty]`
[🔊 Word Audio](media/fr_00_tu.mp3)
> **Articulation:** Tongue high and forward like English *"ee"* (`/i/`), lips tightly rounded like *"oo"* (`/u/`).
---
• 2. Vocabulary Card (01–02, 04–12):markdown
Q: **la fenêtre** *(NOUN | Gender=Fem)*
![la fenêtre](media/fr_11_0042.jpg)
[🔊 Pronunciation](media/fr_11_0042.mp3)
A: **the window**
> *Ouvre la fenêtre, il fait chaud ici.*
> (Open the window, it's hot in here.)
---
• 3. Automated Zipf-Tiered Cloze Card (13–15) with spaCy Morphological Tag:markdown
C: Je ne pensais pas qu'il [fût] déjà parti.
[🔊 Audio](media/fr_14_0412.mp3)
*(English: I didn't think he had already left.)*
`Grammar: être (VERB) | Mood=Subjunctive | Tense=Imperfect | Person=3 | Number=Sing`
Use code with caution.
• 3. Static Syntactic & Grammar Trap Card (03 & 16):markdown
C: Je [sais] parler français, mais je ne [connais] pas bien Paris.
[🔊 Audio](media/fr_16_0001.mp3)
*(English: I know how to speak French, but I don't know Paris well.)*
`Trap: savoir (skill/fact) vs. connaître (familiarity with place/person)`
---

3. Core Features

1. 16-File Ordered Curriculum Output: Generates 16 sequential .md files under OUTPUT_DIR/<lang>/:
	• Decks 01–12 (~697 cards): High-leverage syntactic anchors, baseline sentence frames, core verbs/adjectives, and concrete visualizable nouns (01_pronouns_determiners.md through 12_colors.md).
	• Decks 13–15 (4,500 cards): Progressive, frequency-ordered Clozemaster-style sentence decks (13_cloze_beginner.md, 14_cloze_intermediate.md, 15_cloze_advanced.md).
	• Deck 16 (~40 cards): 16_grammar_traps.md — curated minimal-pair contrast drills (recommended to be drilled right after 03_sentence_constructions.md to prime perceptual noticing before bulk immersion).
2. Dual-Purpose Tatoeba / ManyThings Corpus Pipeline:
	• Reuses a single local bilingual sentence TSV (fra-eng.tsv, por-eng.tsv, spa-eng.tsv from Tatoeba or ManyThings.org) both to supply authentic i+1 example sentences for base vocabulary cards (01–12) and to mine 4,500 tiered cloze sentences (13–15).
3. Hybrid Card Formats (Q:/A: and C: Cloze with Morphological Spotlight Tags):
	• Vocabulary Cards (Q: / A:): Front displays target word/lemma, grammatical tags (POS, gender), linked .mp3/.opus audio, and (for concrete nouns) a local thumbnail image. Back displays primary English definition(s) and a natural bilingual i+1 example sentence.
	• Automated Zipf-Tiered Clozes (13–15): Tokenizes candidate sentences with wordfreq, identifies the single rarest content word (NOUN, VERB, ADJ, ADV) as the i+1 target, wraps that surface token in [brackets], enforces MAX_CLOZE_PER_LEMMA, sorts descending by Zipf frequency, and appends an auto-parsed one-line spaCy morphological spotlight tag (e.g., `Grammar: être (VERB) | Mood=Subjunctive | Tense=Imperfect | Person=3 | Number=Sing`) on the back of the card to prime passive pattern recognition.
	• Static Construction & Trap Clozes (03 & 16): Renders curated bracketed [target] drills paired with edge-tts audio and explicit syntactic/contrast hints.
4. Regional Dialect Enforcement:
	• Prioritizes es-MX (with es-AR fallback) and pt-BR lexical variants from Kaikki/Wiktionary dialect tags (Mexico, Rioplatense, Brazil) and selects matching regional edge-tts neural voices.
5. Resumable Multi-Stage SQLite Pipeline:
	• Persists parsed dictionary metadata, indexed Tatoeba sentence matches, and per-card media completion flags (meta_done, audio_done, image_done) in SQLite (CACHE_DB). Interrupting execution (Ctrl+C) and re-running resumes seamlessly without duplicating work.
6. Static Phoneme Inventory Struct (PHONOLOGY_INVENTORIES):
	• Each language (fr, pt-BR, es-MX) gets a curated static list of its ~30–38 distinct phonemes (specifically highlighting contrastive sounds that trip up English speakers—such as French /y/ vs. /u/ and nasal vowels /ɑ̃, ɛ̃, ɔ̃, œ̃/, Brazilian Portuguese palatalized /tʃ, dʒ/ and nasal diphthongs /ɐ̃w̃/, and Mexican Spanish tap /ɾ/ vs. trill /r/ and /ɲ/).
	• Each entry defines: (ipa_symbol, articulatory_cue, wikimedia_diagram_filename, example_word, english_gloss).
2. Two Distinct Audio Clips Per Card:
	• Clip 1 (Isolated Phoneme Audio): Pulled directly from Wikimedia Commons’ open IPA audio repository (e.g., File:Close_front_rounded_vowel.ogg / .mp3—the exact standard recordings used on Wikipedia's IPA charts).
	• Clip 2 (Example Word Audio): Pulled from Wikimedia Commons / Lingua Libre human recordings (which host hundreds of thousands of native fr, pt-BR, and es-MX word pronunciations via unauthenticated REST API) with edge-tts as an automatic deterministic fallback.
3. Articulatory Posture Image (Sagittal Vocal Tract / Vowel Trapezoid):
	• Fetched from Wikimedia Commons’ open SVG/PNG repository of midsagittal vocal-tract diagrams (showing tongue height, tongue advancement, lip rounding, and lowered velum for nasal airflow) and vowel charts.

4. Constraints & Guardrails

• Zero Paid APIs or Auth Keys: Must rely exclusively on local Python packages (wordfreq, spacy, edge-tts, aiohttp/requests), local data dumps (Tatoeba/ManyThings TSVs, Kaikki.org Wiktionary JSONL), and unauthenticated public endpoints.
• Strict Rate-Limit & Network Etiquette:
	• All HTTP requests to Wikimedia Commons must include a descriptive User-Agent header per Wikimedia API guidelines and enforce IMAGE_REQUEST_DELAY_SEC throttling plus exponential backoff on HTTP 429/503.
	• edge-tts synthesis must be bounded via asyncio.Semaphore(TTS_CONCURRENCY) to prevent socket exhaustion or temporary IP throttling, with GENERATE_CLOZE_AUDIO allowing users to bypass bulk audio generation when instant text-only output is desired.
• Concrete Noun Image Filtering: Images must only be queried for concrete nouns (10_body_parts, 11_nouns_concrete, and visualizable items in 08_time_calendar). Abstract nouns, function words, verbs, cloze drills, and grammar traps must never trigger image searches.
• Idempotent & Non-Destructive Markdown Rendering: Generated .md files must use deterministic formatting compatible with repeater’s meaning-only hashing so re-running the renderer preserves existing FSRS review intervals.

5. Anti-Features (Explicitly Out of Scope)

• No LLM / AI API Dependencies: No OpenAI, Anthropic, Gemini, or local Ollama inference calls; all definitions, POS tags, morphological spotlight tags, cloze selections, and example sentences come from deterministic corpora and static seed structs.
• No Direct Web Scraping of Protected Sites: Must not scrape Forvo, Google Images, or commercial dictionaries behind Cloudflare/CAPTCHAs.
• No Proprietary Binary Export Formats: Will not generate .apkg SQLite archives or communicate with AnkiConnect; plain-text Markdown + local media/ folder is the sole output format.
• No GUI or Interactive TUI: This script is strictly a batch CLI generator; reviewing is delegated entirely to repeater.

6. Script Architecture & Performance Best Practices


Single-File Modular Layout (langdeck-gen.py)

1. Section 1: Configuration & Static Pedagogical Structs — Top-level constants, regional voice mappings, Zipf tier thresholds, closed-class semantic seed tables (colors, numbers, time/calendar, pronouns/negation), SENTENCE_CONSTRUCTIONS (03), and GRAMMAR_TRAPS (16).
2. Section 2: SQLite State & Index Layer (StateStore) — Uses sqlite3 in WAL mode to cache parsed Kaikki entries, indexed Tatoeba/ManyThings sentences, and per-card completion flags.
3. Section 3: Streaming Corpus Ingestion (CorpusLoader)
	• Memory Efficiency: Streams multi-gigabyte Kaikki JSONL dumps line-by-line (for line in f:), indexing only lemmas present in the top 20,000 wordfreq list + seed sets.
	• Inverted Sentence & Zipf Index: Pre-indexes Tatoeba/ManyThings sentences in SQLite with precomputed min_content_zipf, target_token, and serialized spaCy morphological spotlight strings so both base-deck i+1 example lookups and the 4,500 tiered cloze selections execute in milliseconds.
4. Section 4: NLP Classification & Deck Planner (DeckPlanner) — Runs spaCy with unnecessary pipeline components disabled (nlp.select_pipes(enable=["tok2vec", "morphologizer", "tagger", "lemmatizer"])) via nlp.pipe(..., batch_size=512). Populates 01–12 up to CATEGORY_QUOTAS without duplicate lemmas, selects 13–15 across Zipf bands enforcing MAX_CLOZE_PER_LEMMA, and loads 16_grammar_traps from GRAMMAR_TRAPS.
5. Section 5: Concurrent Media Pipeline (MediaFetcher) — Uses asyncio + edge-tts to batch-generate word and sentence audio files (media/<lang>_<deck>_<id>.mp3) and polite async HTTP calls to fetch Wikimedia Commons thumbnails (media/<lang>_<deck>_<id>.jpg), skipping files where path.exists() and path.stat().st_size > 0.
6. Section 6: Deterministic Markdown Renderer (MarkdownWriter) — Writes clean UTF-8 .md files (01 through 16) with relative media links (media/...) and --- card delimiters.

7. Required Local Environment & External Datasets

• Python Packages: wordfreq, spacy, edge-tts, aiohttp (or requests)
• spaCy Models: fr_core_news_sm, pt_core_news_sm, es_core_news_sm
• Local Data Files (in DATA_DIR):
	• Tab-delimited bilingual sentence pairs from Tatoeba or ManyThings.org (fra-eng.tsv, por-eng.tsv, spa-eng.tsv)
	• Kaikki.org Wiktionary JSONL extracts (kaikki.org-dictionary-French.jsonl, Portuguese.jsonl, Spanish.jsonl)
Would you like me to generate the complete langdeck-gen.py single-file Python implementation from this finalized spec now?


