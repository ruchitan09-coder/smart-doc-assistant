// Chat questions come in two kinds:
//
//  * Specific:  "What accuracy did the classifier achieve?"
//    -> semantic search finds the few chunks that mention it.
//
//  * Broad:     "Summarize this document", "What are the key points?"
//    -> these words appear nowhere in the document, so semantic search has
//       nothing to match (measured with this app's embedding model: broad
//       prompts sit at distance ~0.87-0.95 from every chunk, about the same
//       as an unrelated question). They need an even sample of the whole
//       document instead.
//
// This is a cheap, deterministic check -- no extra model call.

const BROAD_PATTERNS: RegExp[] = [
  /\bsummar(y|ize|ise|ies|izing|ising)\b/i,
  /\bover-?view\b/i,
  /\b(tl;?dr|gist|recap|synopsis)\b/i,
  /\bhighlights?\b/i,
  /\boutline\b/i,
  /\btable of contents\b/i,
  /\bkey (points?|takeaways?|ideas?|findings?|details?|facts?)\b/i,
  /\bmain (points?|ideas?|topics?|themes?|conclusions?|findings?|takeaways?)\b/i,
  /\bimportant (dates?|points?|details?|facts?|things?)\b/i,
  /\baction items?\b/i,
  /\b(simple|plain|easy|layman'?s?) (language|terms|words|english)\b/i,
  /\bexplain (this|it|the (document|file|pdf|report|paper))\b/i,
  /\bwhat('?s| is| are) (this|these|the) (document|file|pdf|report|paper|text|doc)s?\b.*\babout\b/i,
  /\babout (this|the) (document|file|pdf|report|paper|text|doc)\b/i,
  /\bwhat does (this|the) (document|file|pdf|report|paper|text|doc) (say|cover|contain|discuss)\b/i,
];

// Longer questions are almost always specific ("What conclusion did the
// authors draw about accuracy?"), even if they contain a broad word.
const MAX_BROAD_WORDS = 12;

export function isBroadQuestion(question: string): boolean {
  const q = question.trim();
  if (!q) return false;
  if (q.split(/\s+/).length > MAX_BROAD_WORDS) return false;
  return BROAD_PATTERNS.some((pattern) => pattern.test(q));
}

// ---------------------------------------------------------------------------
// Conversation-level intent: lets the chat behave like a chatbot instead of a
// search box. "hi" or "thanks" must not be run through document retrieval
// (that produced a cold "couldn't find any relevant information").
// ---------------------------------------------------------------------------

const SMALL_TALK_PATTERNS: RegExp[] = [
  /^(hi|hii+|hello|hey|heya|hola|namaste|yo|sup|good (morning|afternoon|evening))\b[\s!.,?]*(there|assistant|bot|buddy|friend)?[\s!.,?]*$/i,
  /^(thanks|thank you|thx|ty|thanks a lot|thank you so much|many thanks|cheers)\b[\s!.,]*(a lot|so much|man|buddy)?[\s!.,]*$/i,
  /^(ok|okay|k|cool|great|nice|awesome|perfect|got it|i see|understood|alright|sure|fine|good)[\s!.,]*$/i,
  /^(bye|goodbye|see you|see ya|good night|take care)\b[\s!.,]*$/i,
  /^how are you\b.*$/i,
  /^(who|what) are you\b.*$/i,
  /^what('?s| is) your name\b.*$/i,
  /^what can you (do|help( me)? with)\b.*$/i,
  /^(help|help me|can you help( me)?)[\s!.,?]*$/i,
  /^how (do|can) (i|you) (use|work with) (this|you)\b.*$/i,
];

const MAX_SMALL_TALK_WORDS = 10;

export function isSmallTalk(question: string): boolean {
  const q = question.trim();
  if (!q) return false;
  if (q.split(/\s+/).length > MAX_SMALL_TALK_WORDS) return false;
  return SMALL_TALK_PATTERNS.some((pattern) => pattern.test(q));
}

// Follow-up questions lean on earlier turns ("why?", "explain the second
// point", "what about the dates?"). Detecting them lets the chat rewrite the
// question into a standalone one before searching the document.
const FOLLOW_UP_PATTERNS: RegExp[] = [
  /\b(it|its|this|that|these|those|they|them|their|he|she|his|her)\b/i,
  /\b(above|previous|earlier|last|former|latter|same|other|another|more|further)\b/i,
  /\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\b/i,
  /^(why|how come|how so|and|also|then|so|what about|how about|can you elaborate|elaborate|expand|explain more|tell me more|go on|continue|give an example|for example)\b/i,
];

const MAX_SHORT_FOLLOW_UP_WORDS = 7;

export function looksLikeFollowUp(question: string): boolean {
  const q = question.trim();
  if (!q) return false;
  if (q.split(/\s+/).length <= MAX_SHORT_FOLLOW_UP_WORDS) return true;
  return FOLLOW_UP_PATTERNS.some((pattern) => pattern.test(q));
}

// ---------------------------------------------------------------------------
// Comparison questions across several documents ("compare the two reports",
// "what is different between them?"). Plain similarity search would fill the
// top results with the single best-matching document; these questions need
// evidence from EACH selected document.
// ---------------------------------------------------------------------------

const COMPARISON_PATTERNS: RegExp[] = [
  /\bcompar(e|es|ed|ing|ison|isons)\b/i,
  /\bdifferen(ce|ces|t)\b|\bdiffer(s)?\b/i,
  /\b(versus|vs\.?)\b/i,
  /\bcontrast\b/i,
  /\bsimilarit(y|ies)\b|\bin common\b/i,
  /\bboth (documents|files|reports|papers|of them)\b/i,
  /\b(each|every) (document|file|report|paper|one)\b/i,
  /\bacross (the |all )?(documents|files|reports|papers)\b/i,
];

export function isComparisonQuestion(question: string): boolean {
  const q = question.trim();
  if (!q) return false;
  return COMPARISON_PATTERNS.some((pattern) => pattern.test(q));
}
