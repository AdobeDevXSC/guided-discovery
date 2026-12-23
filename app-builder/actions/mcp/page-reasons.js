// What the assessment pages decide themselves, in words for people who aren't developers. The left side is the reason in
// lib/code-controlled-questions.js, word for word; a reason that isn't here is shown as it is there.
const FIXED = 'fixed on the page and can\'t be changed here'

const WORDS = {
  'Focus cards: the card descriptions and the guided card\'s introduction are written in the page. The first question; its position can\'t change.':
    `the answers are shown as cards. The descriptions on the cards are ${FIXED}. It is always the first question.`,
  'The page calls this focus "Understand Your Customers" in the needs introduction and the banners of later sections.':
    `later parts of the page call this focus "Understand Your Customers". That name is ${FIXED}.`,
  'The page calls this focus "Act on What You Know" in the needs introduction and the banners of later sections.':
    `later parts of the page call this focus "Act on What You Know". That name is ${FIXED}.`,
  'The chosen focus filters needs, tracked items, segments and roles, and orders later questions. An added focus shows everything.':
    'the focus a person picks decides which needs, tracked items, segments and roles they see, and the order of later questions. Someone who picks a newly added focus sees everything.',
  'The help is replaced by an introduction that names the focus while the needs are filtered by it. Descriptions of the needs are written in the page.':
    `while the page shows only the needs that match the focus, an introduction takes the place of the help text. That introduction and the descriptions of the needs are ${FIXED}.`,
  'Cards and a yes/no swipe flow, always right after the focus.':
    `people go through the answers as cards and say yes or no to each. This layout, and its place right after the focus question, are ${FIXED}.`,
  'Each built-in need suggests capabilities in the summary. An added need suggests none.':
    'the original needs each suggest capabilities in the summary. A newly added need suggests none.',
  'Slider: the first four options are its stops, in the page\'s order, with captions written in the page. Added options become buttons below it.':
    `it is a slider made of the first four options. Their order and the captions are ${FIXED}. Added options appear as buttons below the slider.`,
  'Slider: the options are its stops, in the page\'s order. Added options become buttons below it.':
    `it is a slider made of the original options. Their order is ${FIXED}. Added options appear as buttons below the slider.`,
  'Item list, filters and a swipe flow. Category, complexity and the Customer Journey Analytics mapping of each item are written in the page; an added item says it is to be mapped.':
    `the category, the complexity and the match in Customer Journey Analytics shown for each item are ${FIXED}. A newly added item says that its match still has to be worked out.`,
  'In the swipe flow, items in the categories usual for the industry come first, otherwise those matching the focus. The hint for the role is written in the page.':
    `when people go through the items one by one, those that fit their industry or focus come first. The hint for their role is ${FIXED}.`,
  'Asked on each tracked item\'s mapping card; the choices One, Multiple and Not sure are written in the page. Always after the tracked items, and gone when that question is retired.':
    `it is asked about each tracked item. The choices One, Multiple and Not sure are ${FIXED}. It always comes after the tracked items, and it disappears when that question is retired.`,
  'The example of each segment is written in the page for the person\'s industry.':
    `the example shown with each segment depends on the person's industry and is ${FIXED}.`,
  'Pattern cards, a drop zone and a swipe flow; descriptions and container logic are written in the page.':
    `people sort the answers as cards. The descriptions and the explanations on the cards are ${FIXED}.`,
  'The suggested target in the section\'s banner is written in the page for the focus.':
    `the target that the page suggests at the top of the section depends on the focus and is ${FIXED}.`,
  'Two zones and a swipe flow; the zone names (Gap for us, Already in place) and each control\'s description are written in the page.':
    `people sort the answers into two groups. The names of the groups (Gap for us, Already in place) and the description of each answer are ${FIXED}.`,
  'One card per role with an owner name and a follow-up mark; what changes for each role is written in the page.':
    `each role is a card where people add a name and can ask for a follow-up. The text about what changes for the role is ${FIXED}.`,
  'In the guided flow, roles that match the focus come first.':
    'in the guided version, roles that match the focus come first.',
  'Slider: the first three options are its stops, in the page\'s order, with captions written in the page. Added options become buttons below it.':
    `it is a slider made of the first three options. Their order and the captions are ${FIXED}. Added options appear as buttons below the slider.`,
  'Cards that always come last in the section. Descriptions are written in the page.':
    `the answers are cards that always come last in the section. Their descriptions are ${FIXED}.`
}

const plainReason = (reason) => (Object.hasOwn(WORDS, reason) ? WORDS[reason] : reason)

module.exports = { plainReason }
