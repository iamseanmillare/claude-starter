// model-alias.js — single source of truth for CC model alias equivalence.
//
// CC's `/model` command and model picker persist short aliases (opus, sonnet,
// haiku, fable) to settings.json. A bare alias means "the latest model in that
// family", so `opus` is equivalent to the pinned canonical id `claude-opus-5`.
// Without this, the audit's exact-string check flags every `/model opus` session
// as drift (false positive). Used by smoke.js model_default.
//
// Matching rules:
//   - exact string match always wins
//   - a bare family alias (opus/sonnet/...) matches a canonical id of the SAME
//     family (robust to version bumps — `opus` tracks whatever the latest Opus is)
//   - two DISTINCT canonical ids never match (so a stale pin like claude-opus-4-8
//     vs claude-opus-5 is still caught as real drift)

const FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'];

function isBareAlias(m) {
  return FAMILIES.includes(String(m || '').toLowerCase());
}

// canonical id (claude-opus-5) or bare alias (opus) -> family ('opus'); else null
function familyOf(m) {
  const s = String(m || '').toLowerCase();
  if (isBareAlias(s)) return s;
  const match = s.match(/claude-(opus|sonnet|haiku|fable)/);
  return match ? match[1] : null;
}

// True when actual and expected refer to the same underlying model.
function sameModel(actual, expected) {
  if (actual === expected) return true;
  if (actual == null || expected == null) return false;
  // alias-vs-canonical (or alias-vs-alias): compare by family
  if (isBareAlias(actual) || isBareAlias(expected)) {
    const fa = familyOf(actual);
    const fe = familyOf(expected);
    return fa != null && fa === fe;
  }
  return false; // two distinct canonical ids
}

// The model CC starts with. `/model` removes settings.json `model` when you pick the
// built-in default, so an absent key is a choice, not drift: the default then shows up
// only as the model the statusline last rendered (cache/statusline/current-model.json).
// That cache is the live session model, so a per-session `/model` override reads as
// the default until the next session renders.
function effectiveModel(settings, claudeDir) {
  if (settings && settings.model) return { model: settings.model, source: 'settings.json model' };
  try {
    const live = JSON.parse(require('fs').readFileSync(
      require('path').join(claudeDir, 'cache', 'statusline', 'current-model.json'), 'utf8'));
    if (live && live.id) return { model: live.id, source: 'CC built-in default (live session model)' };
  } catch (e) {}
  return { model: null, source: 'none' };
}

module.exports = { FAMILIES, isBareAlias, familyOf, sameModel, effectiveModel };
