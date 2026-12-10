/**
 * embed.js — local sentence embeddings via Transformers.js (no API, no cost).
 *
 * Model: Xenova/multi-qa-MiniLM-L6-cos-v1 (384-dim). Asymmetric / Q&A-tuned —
 * built for short-question -> long-passage retrieval, which is exactly how the
 * brain is searched (tiny query vs. full knowledge entry). Downloads once to
 * cache/rinnegan/models, then runs fully offline on CPU.
 *
 * Note: this is the right model for SEARCH (asymmetric). Symmetric tasks like
 * dedup / auto-linking (entry vs entry) would want all-MiniLM-L6-v2 instead —
 * add it as a second model + index only when those tasks move to embeddings.
 *
 * Exports (all from one cached pipeline):
 *   await embedText(str)        -> Float32Array(384), mean-pooled + normalized
 *   await embedBatch([str,...]) -> [Float32Array(384), ...]
 *   await chunkText(str)        -> [str], or several windows when it exceeds MAX_TOKENS
 *   cosineSim(a, b)             -> dot product (vectors are pre-normalized)
 *   MODEL, DIM, MAX_TOKENS
 */

const path = require('path');
const os = require('os');

const MODEL = 'Xenova/multi-qa-MiniLM-L6-cos-v1';
const DIM = 384;

// The encoder's hard input window. Anything past it is dropped by the tokenizer
// before the model ever sees it, silently. Measured 2026-09-18 over the live brain:
// 149 of 1364 entries ran past it, 38,927 tokens (11.2% of the corpus) were
// unreachable, and embedding one such entry whole scored cosine 0.9996 against
// embedding only its first 510 tokens - the remainder contributed nothing at all.
const MAX_TOKENS = 512;
const CHUNK_TOKENS = 480;   // under the window, leaving room for the [CLS]/[SEP] pair
const CHUNK_OVERLAP = 60;   // carried across each seam so a split sentence still matches

let _pipe = null;
let _tok = null;

async function getPipeline() {
  if (_pipe) return _pipe;
  // @huggingface/transformers is ESM-only; load it from CommonJS via dynamic import.
  const { pipeline, env } = await import('@huggingface/transformers');
  // Keep the model weights inside the rinnegan cache, predictable + gitignored.
  env.cacheDir = path.join(os.homedir(), '.claude', 'cache', 'rinnegan', 'models');
  env.allowLocalModels = true;
  // Pin dtype to avoid the "dtype not specified" stderr warning (keeps --json clean).
  _pipe = await pipeline('feature-extraction', MODEL, { dtype: 'fp32' });
  return _pipe;
}

// The tokenizer alone, for deciding where to split. Loading it reads tokenizer.json
// (~700KB) and NOT the 86MB ONNX weights, so a rebuild that reuses every vector still
// never pays the model load - which is the whole reason this is separate from
// getPipeline() rather than reaching through _pipe.tokenizer.
async function getTokenizer() {
  if (_tok) return _tok;
  const { AutoTokenizer, env } = await import('@huggingface/transformers');
  env.cacheDir = path.join(os.homedir(), '.claude', 'cache', 'rinnegan', 'models');
  env.allowLocalModels = true;
  _tok = await AutoTokenizer.from_pretrained(MODEL);
  return _tok;
}

/**
 * Split text into overlapping windows that each fit MAX_TOKENS.
 *
 * Returns `[text]` untouched when it already fits, so the ~89% of entries under the
 * window keep exactly one vector and their stored bytes do not change. Only the long
 * ones gain windows, and an entry's score becomes its best window's score (see
 * `semantic.js` bestCosine), so a match anywhere in a long entry surfaces it.
 */
async function chunkText(text) {
  const str = text || '';
  // A token always consumes at least one character, so text shorter than the window
  // cannot exceed it. Sound rather than heuristic, and it skips the tokenizer load
  // entirely for short entries.
  if (str.length <= MAX_TOKENS) return [str];

  const tok = await getTokenizer();
  const ids = tok.encode(str);
  if (ids.length <= MAX_TOKENS) return [str];

  // encode() brackets the content with [CLS]/[SEP]; window over the content ids only.
  const body = ids.slice(1, -1);
  const step = CHUNK_TOKENS - CHUNK_OVERLAP;
  const out = [];
  for (let i = 0; i < body.length; i += step) {
    out.push(tok.decode(body.slice(i, i + CHUNK_TOKENS), { skip_special_tokens: true }));
    if (i + CHUNK_TOKENS >= body.length) break;
  }
  return out;
}

async function embedText(text) {
  const pipe = await getPipeline();
  const out = await pipe(text || '', { pooling: 'mean', normalize: true });
  return Float32Array.from(out.data);
}

async function embedBatch(texts) {
  const pipe = await getPipeline();
  const out = await pipe(texts, { pooling: 'mean', normalize: true });
  // out.data is a flat Float32Array of length texts.length * DIM
  const vecs = [];
  for (let i = 0; i < texts.length; i++) {
    vecs.push(Float32Array.from(out.data.subarray(i * DIM, (i + 1) * DIM)));
  }
  return vecs;
}

// Vectors are L2-normalized, so cosine similarity == dot product.
function cosineSim(a, b) {
  let dot = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) dot += a[i] * b[i];
  return dot;
}

module.exports = { embedText, embedBatch, chunkText, cosineSim, MODEL, DIM, MAX_TOKENS, CHUNK_TOKENS, CHUNK_OVERLAP };
