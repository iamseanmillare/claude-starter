var RULES = [
  [/ation$/, 'ate'], [/ies$/, 'y'], [/ment$/, ''], [/ness$/, ''],
  [/[ai]ble$/, ''], [/ity$/, ''], [/tion$/, 't'], [/sion$/, ''],
  [/ing$/, ''], [/ed$/, ''], [/er$/, ''], [/ly$/, ''], [/s$/, '']
];

function stem(w) {
  if (w.length < 5) return w;
  for (var i = 0; i < RULES.length; i++) {
    if (RULES[i][0].test(w)) return w.replace(RULES[i][0], RULES[i][1]);
  }
  return w;
}

module.exports = stem;
