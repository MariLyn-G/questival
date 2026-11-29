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

export const QUESTS = [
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

export const QUEST_BY_ID = new Map(QUESTS.map((x) => [x.id, x]));
