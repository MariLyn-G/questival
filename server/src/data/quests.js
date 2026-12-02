// Quest catalogue. Loaded once into memory per worker: recommendation is pure
// CPU over this array, so no database round trip sits on the hot path.
//
// energy:     1 = couch-friendly, 2 = some effort, 3 = physically demanding
// budget:     0 = free, 1 = under ~$15, 2 = splurge
// boldness:   1 = cosy, 2 = a little stretch, 3 = well outside the comfort zone
// social:     solo | group | either
// setting:    indoor | outdoor | either

const q = (id, category, title, description, o) => ({
  id,
  category,
  title,
  description,
  tags: o.tags ?? [],
  energy: o.energy ?? 1,
  budget: o.budget ?? 0,
  minutes: o.minutes ?? 30,
  boldness: o.boldness ?? 1,
  social: o.social ?? 'either',
  setting: o.setting ?? 'either',
  xp: o.xp ?? 10 * ((o.boldness ?? 1) + (o.energy ?? 1)),
});

export const CATEGORIES = [
  'adventure',
  'creative',
  'food',
  'kindness',
  'learning',
  'outdoors',
  'social',
  'urban',
  'wellness',
];

// Base quests. Some become templates below; the rest are used as they are.
const BASE = [
  // adventure
  q('adv-01', 'adventure', 'Take the first bus you see', 'Hop on the next bus that arrives, ride it 6 stops and explore wherever you land for 30 minutes.', { energy: 2, budget: 1, minutes: 90, boldness: 3, setting: 'outdoor', social: 'either', tags: ['spontaneous', 'explore'] }),
  q('adv-02', 'adventure', 'Sunrise mission', 'Wake up before dawn and watch the sunrise from the highest point you can reach on foot.', { energy: 2, minutes: 90, boldness: 2, setting: 'outdoor', tags: ['early', 'views'] }),
  q('adv-03', 'adventure', 'Coin-flip walk', 'Walk for 45 minutes, flipping a coin at every intersection: heads left, tails right.', { energy: 2, minutes: 45, boldness: 2, setting: 'outdoor', tags: ['spontaneous', 'explore'] }),
  q('adv-04', 'adventure', 'Night hike', 'Plan a safe, short trail and hike it after dark with a headlamp and a friend.', { energy: 3, budget: 0, minutes: 120, boldness: 3, setting: 'outdoor', social: 'group', tags: ['night', 'nature'] }),
  q('adv-05', 'adventure', 'Try a sport you have never played', 'Book a drop-in class for climbing, fencing, archery or anything new to you.', { energy: 3, budget: 2, minutes: 120, boldness: 3, setting: 'indoor', tags: ['sport', 'new-skill'] }),
  q('adv-06', 'adventure', 'Micro-adventure overnight', 'Pack light and sleep somewhere new within an hour of home: a campsite, a hostel, a friend\'s balcony.', { energy: 3, budget: 1, minutes: 720, boldness: 3, setting: 'outdoor', tags: ['overnight', 'nature'] }),
  q('adv-07', 'adventure', 'Map a secret spot', 'Find a hidden bench, alley or viewpoint in your area and give it a name.', { energy: 2, minutes: 60, boldness: 1, setting: 'outdoor', tags: ['explore', 'urban'] }),

  // creative
  q('cre-01', 'creative', 'Blind contour portrait', 'Draw someone\'s portrait without looking at the paper. Frame the funniest result.', { minutes: 20, boldness: 1, social: 'either', setting: 'indoor', tags: ['drawing', 'silly'] }),
  q('cre-02', 'creative', 'One-minute film', 'Shoot and edit a 60-second film about your morning on your phone.', { energy: 2, minutes: 90, boldness: 2, tags: ['video', 'storytelling'] }),
  q('cre-03', 'creative', 'Six-word memoir', 'Write ten six-word stories about your life. Share your favourite with someone.', { minutes: 15, boldness: 1, setting: 'indoor', tags: ['writing'] }),
  q('cre-04', 'creative', 'Found-object sculpture', 'Build a small sculpture using only things you find on a walk.', { energy: 2, minutes: 60, boldness: 1, setting: 'outdoor', tags: ['making', 'nature'] }),
  q('cre-05', 'creative', 'Write a song in an hour', 'Pick three chords or a free beat and write a full song about your commute.', { minutes: 60, boldness: 2, setting: 'indoor', tags: ['music', 'writing'] }),
  q('cre-06', 'creative', 'Chalk a pavement gallery', 'Draw something joyful on the pavement outside your home for passers-by.', { energy: 2, budget: 1, minutes: 45, boldness: 2, setting: 'outdoor', tags: ['drawing', 'public'] }),
  q('cre-07', 'creative', 'Photo scavenger hunt', 'Photograph something for each letter of your name, in order, in one walk.', { energy: 2, minutes: 60, boldness: 1, setting: 'outdoor', tags: ['photography', 'explore'] }),
  q('cre-08', 'creative', 'Open mic debut', 'Perform anything for three minutes at a local open mic: poem, joke, song.', { energy: 2, budget: 1, minutes: 120, boldness: 3, social: 'group', setting: 'indoor', tags: ['performance', 'public'] }),
  q('cre-09', 'creative', 'Redesign a cereal box', 'Design packaging for an imaginary product that solves a tiny daily annoyance.', { minutes: 45, boldness: 1, setting: 'indoor', tags: ['design', 'silly'] }),

  // food
  q('food-01', 'food', 'Cook a country you have never tasted', 'Spin a globe (or a random country generator) and cook a traditional dish from there.', { energy: 2, budget: 1, minutes: 120, boldness: 2, setting: 'indoor', tags: ['cooking', 'culture'] }),
  q('food-02', 'food', 'Mystery market basket', 'Buy one fruit or vegetable you cannot name and figure out how to eat it.', { budget: 1, minutes: 45, boldness: 2, tags: ['cooking', 'curious'] }),
  q('food-03', 'food', 'Order the thing you can\'t pronounce', 'At a restaurant, ask the staff for their favourite dish and order it without looking at the price.', { budget: 2, minutes: 90, boldness: 2, social: 'either', setting: 'indoor', tags: ['dining', 'spontaneous'] }),
  q('food-04', 'food', 'Picnic for strangers', 'Make a tray of snacks and offer them at a park with a little sign.', { energy: 2, budget: 1, minutes: 90, boldness: 3, setting: 'outdoor', social: 'group', tags: ['sharing', 'public'] }),
  q('food-05', 'food', 'Bake grandma\'s recipe', 'Ask an elder for a family recipe and bake it with them on a call or in person.', { energy: 2, budget: 1, minutes: 120, boldness: 1, setting: 'indoor', tags: ['baking', 'family'] }),
  q('food-06', 'food', 'Three-ingredient challenge', 'Cook a meal using only three ingredients from your cupboard (salt and oil are free).', { minutes: 40, boldness: 1, setting: 'indoor', tags: ['cooking', 'frugal'] }),
  q('food-07', 'food', 'Forage responsibly', 'Join a guided forage walk or identify three edible plants with a field guide.', { energy: 2, minutes: 120, boldness: 2, setting: 'outdoor', tags: ['nature', 'learning'] }),

  // kindness
  q('kind-01', 'kindness', 'Anonymous compliment notes', 'Leave five handwritten compliment notes in public places.', { budget: 0, minutes: 30, boldness: 2, setting: 'either', tags: ['notes', 'public'] }),
  q('kind-02', 'kindness', 'Thank a past teacher', 'Find a teacher or mentor who shaped you and send them a real thank-you message.', { minutes: 20, boldness: 2, setting: 'indoor', tags: ['gratitude', 'writing'] }),
  q('kind-03', 'kindness', 'Litter quest', 'Fill one bag with litter from your favourite outdoor spot.', { energy: 2, minutes: 45, boldness: 1, setting: 'outdoor', tags: ['environment', 'nature'] }),
  q('kind-04', 'kindness', 'Volunteer for an afternoon', 'Sign up for a one-off shift at a food bank, shelter or community garden.', { energy: 2, minutes: 240, boldness: 2, social: 'group', tags: ['community'] }),
  q('kind-05', 'kindness', 'Pay it forward coffee', 'Pay for the next person\'s coffee and leave before they find out.', { budget: 1, minutes: 15, boldness: 2, setting: 'indoor', tags: ['spontaneous', 'public'] }),
  q('kind-06', 'kindness', 'Call someone you miss', 'Phone (not text) someone you have not spoken to in over a year.', { minutes: 30, boldness: 2, setting: 'indoor', tags: ['connection', 'family'] }),

  // learning
  q('learn-01', 'learning', 'Learn 20 words of a new language', 'Pick a language you know nothing of and learn to introduce yourself and order food.', { minutes: 45, boldness: 1, setting: 'indoor', tags: ['language', 'culture'] }),
  q('learn-02', 'learning', 'Teach-back challenge', 'Watch a lecture on a topic you know nothing about, then explain it to a friend in five minutes.', { minutes: 60, boldness: 2, social: 'either', setting: 'indoor', tags: ['curious', 'teaching'] }),
  q('learn-03', 'learning', 'Museum speedrun', 'Visit a museum and find the one object you think is most underrated. Learn everything about it.', { energy: 2, budget: 1, minutes: 120, boldness: 1, setting: 'indoor', tags: ['culture', 'curious'] }),
  q('learn-04', 'learning', 'Fix something broken', 'Repair an item you were going to throw away using a tutorial.', { minutes: 60, boldness: 1, setting: 'indoor', tags: ['making', 'frugal'] }),
  q('learn-05', 'learning', 'Star-gazing session', 'Learn three constellations and find them in the night sky.', { minutes: 60, boldness: 1, setting: 'outdoor', tags: ['night', 'science'] }),
  q('learn-06', 'learning', 'Interview an expert', 'Ask someone with a job you find fascinating for a 20-minute chat.', { minutes: 45, boldness: 3, tags: ['connection', 'curious'] }),
  q('learn-07', 'learning', 'Learn a card trick', 'Master one card trick well enough to fool a friend.', { minutes: 45, boldness: 1, setting: 'indoor', tags: ['new-skill', 'silly'] }),

  // outdoors
  q('out-01', 'outdoors', 'Wild swim', 'Find a safe, known swimming spot and take a dip in natural water.', { energy: 3, minutes: 90, boldness: 3, setting: 'outdoor', tags: ['water', 'nature'] }),
  q('out-02', 'outdoors', 'Tree identification walk', 'Identify ten different trees in your neighbourhood using an app or guide.', { energy: 2, minutes: 60, boldness: 1, setting: 'outdoor', tags: ['nature', 'science'] }),
  q('out-03', 'outdoors', 'Cloud-watching hour', 'Lie on the grass and spot five shapes in the clouds. No phone.', { minutes: 30, boldness: 1, setting: 'outdoor', tags: ['calm', 'nature'] }),
  q('out-04', 'outdoors', 'Summit a local hill', 'Find the highest point within cycling distance and get to the top.', { energy: 3, minutes: 180, boldness: 2, setting: 'outdoor', tags: ['views', 'sport'] }),
  q('out-05', 'outdoors', 'Plant something', 'Plant a seed, a herb or a tree and commit to keeping it alive for a month.', { budget: 1, minutes: 30, boldness: 1, setting: 'outdoor', tags: ['gardening', 'nature'] }),
  q('out-06', 'outdoors', 'Barefoot grass walk', 'Walk barefoot on grass for fifteen minutes and notice every texture.', { minutes: 15, boldness: 1, setting: 'outdoor', tags: ['calm', 'mindful'] }),
  q('out-07', 'outdoors', 'Bike to somewhere new', 'Cycle to a town or neighbourhood you have never visited.', { energy: 3, minutes: 180, boldness: 2, setting: 'outdoor', tags: ['sport', 'explore'] }),

  // social
  q('soc-01', 'social', 'Host a themed potluck', 'Invite friends for a potluck where every dish must fit a silly theme.', { energy: 2, budget: 1, minutes: 180, boldness: 2, social: 'group', setting: 'indoor', tags: ['hosting', 'food'] }),
  q('soc-02', 'social', 'Talk to a stranger', 'Start a genuine conversation with a stranger and learn one surprising thing about them.', { minutes: 15, boldness: 3, social: 'group', tags: ['connection', 'public'] }),
  q('soc-03', 'social', 'Join a local club for one night', 'Attend a meetup, board-game night or running club you have never been to.', { energy: 2, budget: 1, minutes: 120, boldness: 3, social: 'group', tags: ['community', 'new-people'] }),
  q('soc-04', 'social', 'Letter to future friends', 'Write a postcard to three friends and actually post them.', { budget: 1, minutes: 30, boldness: 1, setting: 'indoor', tags: ['writing', 'connection'] }),
  q('soc-05', 'social', 'Skill swap', 'Trade an hour teaching something you know for an hour learning from a friend.', { minutes: 120, boldness: 2, social: 'group', tags: ['teaching', 'new-skill'] }),
  q('soc-06', 'social', 'Trivia night underdogs', 'Assemble an unlikely team and enter a pub quiz.', { energy: 2, budget: 1, minutes: 150, boldness: 2, social: 'group', setting: 'indoor', tags: ['games', 'new-people'] }),
  q('soc-07', 'social', 'Group photo walk', 'Invite two friends to a photo walk; each of you picks a theme.', { energy: 2, minutes: 90, boldness: 1, social: 'group', setting: 'outdoor', tags: ['photography', 'explore'] }),

  // urban
  q('urb-01', 'urban', 'Tourist in your own city', 'Do the most touristy thing in your city that you have always skipped.', { energy: 2, budget: 2, minutes: 180, boldness: 1, setting: 'outdoor', tags: ['explore', 'culture'] }),
  q('urb-02', 'urban', 'Street-art safari', 'Hunt down five murals or pieces of street art and find out who made them.', { energy: 2, minutes: 90, boldness: 1, setting: 'outdoor', tags: ['art', 'explore'] }),
  q('urb-03', 'urban', 'Library card adventure', 'Get a library card and borrow a book from the section you visit least.', { minutes: 45, boldness: 1, setting: 'indoor', tags: ['books', 'curious'] }),
  q('urb-04', 'urban', 'Rooftop or skyline hunt', 'Find a publicly accessible place with a view over the city at golden hour.', { energy: 2, minutes: 60, boldness: 2, setting: 'outdoor', tags: ['views', 'explore'] }),
  q('urb-05', 'urban', 'Eat on a street you have never walked', 'Pick a street on the map you have never set foot on and eat lunch there.', { energy: 2, budget: 1, minutes: 90, boldness: 2, setting: 'outdoor', tags: ['dining', 'explore'] }),
  q('urb-06', 'urban', 'Ride a line end to end', 'Ride a transit line from first stop to last and get off once halfway.', { budget: 1, minutes: 120, boldness: 2, setting: 'either', tags: ['spontaneous', 'explore'] }),

  // wellness
  q('well-01', 'wellness', 'Digital sunset', 'Switch off all screens two hours before bed and do something analogue.', { minutes: 120, boldness: 2, setting: 'indoor', tags: ['calm', 'mindful'] }),
  q('well-02', 'wellness', 'Cold shower finish', 'End your shower with 60 seconds of cold water. Notice how you feel.', { minutes: 5, boldness: 2, setting: 'indoor', tags: ['challenge', 'body'] }),
  q('well-03', 'wellness', 'Silent walk', 'Walk for 30 minutes with no music, podcast or phone. Count the sounds you hear.', { energy: 2, minutes: 30, boldness: 1, setting: 'outdoor', tags: ['mindful', 'calm'] }),
  q('well-04', 'wellness', 'Try a new class', 'Drop into a yoga, pilates, dance or tai chi class for the first time.', { energy: 2, budget: 1, minutes: 75, boldness: 2, social: 'group', setting: 'indoor', tags: ['body', 'new-skill'] }),
  q('well-05', 'wellness', 'Gratitude jar', 'Write down 20 things you are grateful for and put them in a jar.', { minutes: 20, boldness: 1, setting: 'indoor', tags: ['gratitude', 'mindful'] }),
  q('well-06', 'wellness', 'Dance like nobody is watching', 'Play three songs and dance to all of them, start to finish.', { energy: 2, minutes: 15, boldness: 1, setting: 'indoor', tags: ['body', 'silly'] }),
  q('well-07', 'wellness', 'Breathwork break', 'Try ten minutes of box breathing in a place you have never sat before.', { minutes: 10, boldness: 1, tags: ['calm', 'mindful'] }),
];


// ---------------------------------------------------------------------------
// Templates. Each entry replaces a base quest's title and description and
// expands into one quest per value, so "Cook a dish from {country}" becomes
// 15 quests. Variants keep the base quest's energy, budget, time and tags.
// Every value has to read naturally in both sentences.
const TEMPLATES = {
  'adv-03': {
    title: 'Rule walk: {rule}', description: 'Walk for 45 minutes and let one rule pick every turn: {rule}.',
    values: ['flip a coin at each corner', 'turn toward anything red', 'follow the sound of water or birds', 'turn toward the tallest building', 'take every second left', 'walk toward the sun', 'follow the oldest-looking street'],
  },
  'adv-05': {
    title: 'Try {sport} for the first time', description: 'Book a beginner or drop-in session for {sport}. Nobody expects you to be good at it.',
    values: ['indoor climbing', 'fencing', 'archery', 'bouldering', 'boxing', 'squash', 'aerial yoga', 'ice skating', 'roller skating', 'table tennis', 'trampolining', 'badminton'],
  },
  'adv-07': {
    title: 'Map a secret {spot}', description: 'Find a hidden {spot} in your area that most people walk past, and give it a name.',
    values: ['bench', 'alley', 'viewpoint', 'staircase', 'courtyard', 'mural', 'garden', 'shortcut'],
  },
  'cre-01': {
    title: 'Blind contour drawing: {subject}', description: 'Draw {subject} without looking at the paper. Frame the funniest result.',
    values: ['a friend\'s face', 'your own hand', 'your shoes', 'a houseplant', 'your breakfast', 'a pet', 'the view from your window', 'your favourite mug'],
  },
  'cre-03': {
    title: 'Six-word stories: {theme}', description: 'Write ten six-word stories about {theme}. Share your favourite with someone.',
    values: ['your life', 'your hometown', 'your first job', 'your worst holiday', 'your best friend', 'today', 'a mistake you learned from', 'the food you grew up with'],
  },
  'cre-05': {
    title: 'Write a song about {topic} in an hour', description: 'Pick three chords or a free beat and write a full song about {topic}. One hour, no rewrites.',
    values: ['your commute', 'your fridge', 'today\'s weather', 'a neighbour\'s cat', 'Mondays', 'your first phone', 'a lost sock', 'your street'],
  },
  'cre-07': {
    title: 'Photo hunt: {hunt}', description: 'In one walk, photograph {hunt}. Make a grid of the results.',
    values: ['the letters of your name, in order', 'ten yellow things', 'the numbers 1 to 10', 'five faces hiding in objects', 'twelve circles', 'eight interesting doors', 'six good shadows'],
  },
  'cre-09': {
    title: 'Design packaging for {product}', description: 'Sketch the box, the logo and the slogan for {product}.',
    values: ['a gadget that fixes a tiny daily annoyance', 'a bottled version of your favourite smell', 'canned sunshine', 'a cereal for night owls', 'a pill that makes Mondays shorter', 'a sauce named after your street'],
  },
  'food-01': {
    title: 'Cook a dish from {country}', description: 'Find a traditional recipe from {country} and cook it. Bonus: eat it with music from there.',
    values: ['Ethiopia', 'Georgia', 'Peru', 'Vietnam', 'Lebanon', 'Nigeria', 'Korea', 'Portugal', 'Sri Lanka', 'Mexico', 'Turkey', 'Morocco', 'Jamaica', 'Poland', 'Indonesia'],
  },
  'food-06': {
    title: 'Three-ingredient {ingredient}', description: 'Cook a meal built around {ingredient}, using only three ingredients in total (salt and oil are free).',
    values: ['eggs', 'rice', 'potatoes', 'beans', 'pasta', 'bread', 'tomatoes', 'chickpeas', 'oats'],
  },
  'kind-01': {
    title: 'Compliment notes {where}', description: 'Leave five handwritten compliment notes {where} for strangers to find.',
    values: ['in library books', 'on café tables', 'at a bus stop', 'in a park', 'at your workplace', 'in a laundrette', 'on a community noticeboard'],
  },
  'kind-02': {
    title: 'Thank {person}', description: 'Send a real thank-you message to {person} who made a difference to you. Say what they did and what it changed.',
    values: ['a past teacher', 'an old boss', 'a coach', 'a neighbour', 'a doctor or nurse', 'a librarian', 'an old classmate', 'a shopkeeper you see often'],
  },
  'learn-01': {
    title: 'Learn 20 words of {language}', description: 'Learn enough {language} to introduce yourself and order food. Say it out loud to someone.',
    values: ['Swahili', 'Icelandic', 'Tagalog', 'Welsh', 'Turkish', 'Hindi', 'Greek', 'Korean', 'Portuguese', 'Polish', 'Arabic', 'Finnish', 'Japanese', 'Hebrew'],
  },
  'learn-02': {
    title: 'Teach-back: {topic}', description: 'Watch a lecture or read a long article on {topic}, then explain it to a friend in five minutes.',
    values: ['black holes', 'how bees navigate', 'the history of salt', 'how vaccines work', 'game theory', 'why the sky is blue', 'how bridges stay up', 'the Silk Road', 'octopus intelligence', 'how money is created'],
  },
  'learn-03': {
    title: 'Museum speedrun: {museum}', description: 'Visit {museum} and find the one object you think is most underrated. Learn everything about it.',
    values: ['an art museum', 'a science museum', 'a local history museum', 'a natural history museum', 'a design museum', 'a small museum you have never heard of'],
  },
  'learn-07': {
    title: 'Learn {skill}', description: 'Practise until you can show it to a friend: {skill}.',
    values: ['a card trick', 'to juggle three balls', 'the bowline knot', 'to fold an origami crane', 'a coin roll across your knuckles', 'to whistle with your fingers', 'the first layer of a Rubik\'s cube'],
  },
  'out-02': {
    title: 'Identify ten {thing}', description: 'Identify ten different {thing} in your neighbourhood using an app or a field guide.',
    values: ['trees', 'birds', 'wildflowers', 'mosses and lichens', 'insects', 'types of cloud'],
  },
  'out-05': {
    title: 'Plant {plant}', description: 'Plant {plant} and commit to keeping it alive for a month.',
    values: ['a herb', 'sunflower seeds', 'a tomato plant', 'a tree sapling', 'bulbs for spring', 'wildflower seeds for bees', 'a cutting from a friend\'s plant'],
  },
  'soc-01': {
    title: 'Host a potluck: {theme}', description: 'Invite friends for a potluck where every dish has to fit the theme: {theme}.',
    values: ['food from your childhood', 'only yellow food', 'breakfast for dinner', 'food from one film', 'everything on a stick', 'tiny food', 'a country none of you has visited'],
  },
  'soc-02': {
    title: 'Talk to a stranger', description: 'Start a real conversation with a stranger and find out {question}.',
    values: ['one surprising thing about them', 'their favourite place in the city', 'the best advice they have been given', 'what they are looking forward to this week', 'what they wanted to be as a kid', 'the best thing they ate recently'],
  },
  'soc-07': {
    title: 'Group photo walk: {theme}', description: 'Invite two friends on a photo walk. Everyone shoots the theme: {theme}. Compare at the end.',
    values: ['reflections', 'old signs', 'strangers\' dogs', 'the colour blue', 'things that are lost', 'symmetry'],
  },
  'urb-02': {
    title: 'Street-art safari: {area}', description: 'Find five murals or pieces of street art {area} and find out who made them.',
    values: ['near your home', 'near your work', 'in a neighbourhood you rarely visit', 'along one long street', 'near a train station'],
  },
  'urb-03': {
    title: 'Borrow from the {section} shelf', description: 'Get a library card if you need one and borrow a book from the {section} shelf. Read at least one chapter there.',
    values: ['poetry', 'local history', 'graphic novel', 'philosophy', 'science', 'cookbook', 'travel'],
  },
  'well-04': {
    title: 'First {class} class', description: 'Drop into a {class} class for the first time. Stand at the back if you like.',
    values: ['yoga', 'pilates', 'tai chi', 'salsa', 'swing dance', 'spin', 'barre', 'Zumba'],
  },
};

// "the best advice they have been given" -> "the-best-advice-they". Cut at a
// word boundary so ids stay readable.
function slug(v) {
  const full = v.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (full.length <= 24) return full;
  const cut = full.slice(0, 25);
  return cut.slice(0, cut.lastIndexOf('-'));
}

function expand(base) {
  const t = TEMPLATES[base.id];
  if (!t) return [{ ...base, template: base.id }];
  const fill = (text, v) => text.replace(/\{[a-z]+\}/g, v);
  // A title may leave out the variable (e.g. "Talk to a stranger").
  const label = (v) => v.charAt(0).toUpperCase() + v.slice(1);
  return t.values.map((v) => ({
    ...base,
    id: `${base.id}.${slug(v)}`,
    template: base.id,
    variant: label(v),
    title: fill(t.title, v),
    description: fill(t.description, v),
  }));
}

/** Every concrete quest, templates expanded. This is what gets recommended. */
export const QUESTS = BASE.flatMap(expand);

/** One quest per base or template, for browsing (the landing page gallery). */
export const CATALOGUE = BASE.map((b) => expand(b)[0]);

export const TEMPLATE_COUNT = BASE.length;

export const QUEST_BY_ID = new Map(QUESTS.map((x) => [x.id, x]));
// Completions recorded before a quest became a template use the base id.
// Map those to the first variant so the log still shows them.
for (const b of BASE) if (!QUEST_BY_ID.has(b.id)) QUEST_BY_ID.set(b.id, expand(b)[0]);

if (QUEST_BY_ID.size !== QUESTS.length + Object.keys(TEMPLATES).length) {
  throw new Error('Duplicate quest ids after expanding templates');
}
for (const id of Object.keys(TEMPLATES)) if (!BASE.some((b) => b.id === id)) throw new Error(`Template for unknown quest ${id}`);
