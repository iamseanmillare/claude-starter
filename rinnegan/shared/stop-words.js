// Unified stop-word list for all rinnegan scripts.
// Two exports: STOP_SET (object lookup) and STOP_ARRAY (for indexOf consumers).
var words = [
  'the','a','an','is','are','was','were','be','been','being','have','has','had',
  'do','does','did','will','would','could','should','can','may','might',
  'in','on','at','to','for','of','with','by','from','and','but','or',
  'if','not','no','nor','so','than','too','very','just','don','that',
  'this','it','its','you','your','i','my','me','we','our','he','she',
  'they','them','what','which','who','when','where','why','how',
  'yes','ok','okay','sure','yeah','yep','nah','nope','please','thanks',
  'all','each','every','both','few','more','most','other','some',
  'such','only','own','same','about','up','out','into','also',
  'through','during','before','after','above','below','between','off',
  'over','under','again','further','then','once','here','there',
  'these','their','else',
  'use','used','using','file','files','add','added','set',
  'get','run','new','now','see','way','need','still','like','make',
  'her','his','one','done','because'
];

var STOP_SET = {};
for (var i = 0; i < words.length; i++) STOP_SET[words[i]] = 1;

module.exports = { STOP_SET: STOP_SET, STOP_ARRAY: words };
