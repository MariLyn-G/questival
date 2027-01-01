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
  // Seasonal quests are only picked in these seasons (Explorer: a week early).
  ...(o.seasons ? { seasons: o.seasons } : {}),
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
  // Short adventures (15 minutes or less) for people with little time.
  q('adv-08', 'adventure', 'Take the other exit', 'Leave home, work or the station by a door or route you never use, then walk five minutes in the new direction.', { energy: 2, minutes: 10, boldness: 1, setting: 'outdoor', tags: ['explore', 'spontaneous'] }),
  q('adv-09', 'adventure', 'Lunch somewhere new', 'Eat today\'s lunch somewhere you have never eaten it: a stairwell window, a different bench, a quiet corner of a station.', { minutes: 15, boldness: 2, tags: ['spontaneous', 'explore'] }),
  q('adv-10', 'adventure', 'Ask for the local secret', 'Ask someone who works nearby for one thing around here that most people miss. Go and see it.', { energy: 2, minutes: 15, boldness: 3, tags: ['new-people', 'explore'] }),
  q('adv-11', 'adventure', 'Five-minute summit', 'Climb the highest point you can reach in five minutes (a car park roof, a footbridge, a hill) and look around for five more.', { energy: 2, minutes: 15, boldness: 1, setting: 'outdoor', tags: ['views', 'sport'] }),
  q('adv-12', 'adventure', 'Geocache hunt', 'Install a free geocaching app and find one hidden cache near you. Sign the log and put it back exactly as it was.', { energy: 2, minutes: 60, boldness: 1, setting: 'outdoor', tags: ['explore', 'curious'] }),
  q('adv-13', 'adventure', 'Ticket to the next town', 'Buy the cheapest return ticket to a town you have never visited. Spend two hours there with no plan.', { energy: 2, budget: 1, minutes: 240, boldness: 2, setting: 'outdoor', tags: ['explore', 'spontaneous'] }),
  q('adv-14', 'adventure', 'Play an escape room', 'Book an escape room with friends. Agree on no hints for the first 20 minutes.', { energy: 2, budget: 2, minutes: 90, boldness: 2, social: 'group', setting: 'indoor', tags: ['games', 'curious'] }),
  q('adv-15', 'adventure', 'Navigate without a phone', 'Draw a route on paper, put your phone away and walk it with only your drawing. Keep the phone on you for emergencies.', { energy: 2, minutes: 60, boldness: 2, setting: 'outdoor', tags: ['explore', 'challenge'] }),
  q('adv-16', 'adventure', 'Camp at home', 'Sleep in a tent in a garden, on a balcony or on the living-room floor. No beds and no screens until morning.', { energy: 2, minutes: 600, boldness: 1, tags: ['overnight', 'silly'] }),
  q('adv-17', 'adventure', 'Breakfast two stations away', 'Get off two stops past the ones you know and have breakfast at the first place that looks busy.', { energy: 2, budget: 1, minutes: 90, boldness: 2, setting: 'outdoor', tags: ['explore', 'dining'] }),
  q('adv-18', 'adventure', 'Zip line day', 'Book a zip line or treetop rope course with a licensed operator. Go first.', { energy: 3, budget: 2, minutes: 180, boldness: 3, setting: 'outdoor', tags: ['sport', 'views'] }),
  q('adv-19', 'adventure', 'Trial flying lesson', 'Book an introductory lesson at a flying school, where an instructor shares the controls with you.', { energy: 2, budget: 2, minutes: 180, boldness: 3, setting: 'outdoor', tags: ['views', 'new-skill'] }),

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
  q('cre-10', 'creative', 'Ten-minute zine', 'Fold one sheet of paper into an eight-page mini zine and fill it with your week.', { minutes: 15, boldness: 1, setting: 'indoor', tags: ['writing', 'drawing', 'making'] }),
  q('cre-11', 'creative', 'Three haiku', 'Write three haiku about things you notice on one journey today.', { minutes: 10, boldness: 1, tags: ['writing'] }),
  q('cre-12', 'creative', 'Shelf exhibition', 'Turn one shelf or windowsill into a tiny exhibition. Write a title card for it.', { minutes: 15, boldness: 1, setting: 'indoor', tags: ['design', 'making'] }),
  q('cre-13', 'creative', 'Field recording', 'Record one minute of the most interesting sound you can find outside and give it a title.', { minutes: 10, boldness: 1, setting: 'outdoor', tags: ['music', 'explore'] }),
  q('cre-14', 'creative', 'Draw the same thing five times', 'Pick one object and draw it five times: in 30 seconds, one minute, two, five and ten. Keep all five.', { minutes: 20, boldness: 1, setting: 'indoor', tags: ['drawing', 'new-skill'] }),
  q('cre-15', 'creative', 'Charity-shop makeover', 'Buy one cheap thing from a charity shop (a frame, a shirt, a vase) and turn it into something you would keep.', { energy: 2, budget: 1, minutes: 120, boldness: 1, tags: ['making', 'design'] }),
  q('cre-16', 'creative', 'Throw a pot', 'Book a beginner pottery session and make one bowl. Use it even if it comes out wonky.', { energy: 2, budget: 2, minutes: 120, boldness: 2, setting: 'indoor', tags: ['making', 'new-skill'] }),
  q('cre-17', 'creative', 'Carve a stamp from an eraser', 'Cut a simple shape into a rubber eraser, press it on an ink pad and make a pattern. Cut away from your fingers.', { budget: 1, minutes: 60, boldness: 1, setting: 'indoor', tags: ['making', 'design'] }),
  q('cre-18', 'creative', 'Junk-mail collage', 'Make a portrait or a landscape using only paper that was headed for the recycling.', { minutes: 45, boldness: 1, setting: 'indoor', tags: ['making', 'frugal'] }),
  q('cre-19', 'creative', 'Best paper aeroplane', 'Fold five different paper aeroplanes, test each one three times and write down which design flew furthest.', { minutes: 30, boldness: 1, setting: 'indoor', tags: ['making', 'silly'] }),
  q('cre-20', 'creative', 'Paint what you see outside', 'Take a small set of watercolours to a park and paint the view in under an hour. Do not fix it at home.', { budget: 1, minutes: 60, boldness: 2, setting: 'outdoor', tags: ['drawing', 'nature'] }),
  q('cre-21', 'creative', 'Mix your own perfume', 'Book a perfume workshop and leave with a scent nobody else has. Name it after a place.', { budget: 2, minutes: 120, boldness: 1, setting: 'indoor', tags: ['making', 'curious'] }),

  // food
  q('food-01', 'food', 'Cook a country you have never tasted', 'Spin a globe (or a random country generator) and cook a traditional dish from there.', { energy: 2, budget: 1, minutes: 120, boldness: 2, setting: 'indoor', tags: ['cooking', 'culture'] }),
  q('food-02', 'food', 'Mystery market basket', 'Buy one fruit or vegetable you cannot name and figure out how to eat it.', { budget: 1, minutes: 45, boldness: 2, tags: ['cooking', 'curious'] }),
  q('food-03', 'food', 'Order the thing you can\'t pronounce', 'At a restaurant, ask the staff for their favourite dish and order it without looking at the price.', { budget: 2, minutes: 90, boldness: 2, social: 'either', setting: 'indoor', tags: ['dining', 'spontaneous'] }),
  q('food-04', 'food', 'Picnic for strangers', 'Make a tray of snacks and offer them at a park with a little sign.', { energy: 2, budget: 1, minutes: 90, boldness: 3, setting: 'outdoor', social: 'group', tags: ['sharing', 'public'] }),
  q('food-05', 'food', 'Bake grandma\'s recipe', 'Ask an elder for a family recipe and bake it with them on a call or in person.', { energy: 2, budget: 1, minutes: 120, boldness: 1, setting: 'indoor', tags: ['baking', 'family'] }),
  q('food-06', 'food', 'Three-ingredient challenge', 'Cook a meal using only three ingredients from your cupboard (salt and oil are free).', { minutes: 40, boldness: 1, setting: 'indoor', tags: ['cooking', 'frugal'] }),
  q('food-07', 'food', 'Forage responsibly', 'Join a guided forage walk or identify three edible plants with a field guide.', { energy: 2, minutes: 120, boldness: 2, setting: 'outdoor', tags: ['nature', 'learning'] }),
  q('food-08', 'food', 'Blind taste test', 'Line up three versions of one thing (crisps, apples, teas, chocolate) and rank them with your eyes closed.', { budget: 1, minutes: 15, boldness: 1, setting: 'indoor', tags: ['curious', 'silly'] }),
  q('food-09', 'food', 'The spice you never use', 'Find a spice at the back of your cupboard, look up what it is usually for, and add a pinch to your next meal.', { minutes: 10, boldness: 1, setting: 'indoor', tags: ['cooking', 'curious'] }),
  q('food-10', 'food', 'Menu-worthy toast', 'Make the best-looking slice of toast you can from what is in your kitchen. Photograph it like a restaurant would.', { minutes: 10, boldness: 1, setting: 'indoor', tags: ['cooking', 'silly'] }),
  q('food-11', 'food', 'Make one cup properly', 'Make tea or coffee the slow way: measure, time it and taste it. Write down what changed compared to usual.', { minutes: 15, boldness: 1, setting: 'indoor', tags: ['calm', 'curious'] }),
  q('food-12', 'food', 'Leftovers, renamed', 'Turn leftovers into a new dish, give it a restaurant name and write the one-line menu description.', { minutes: 30, boldness: 1, setting: 'indoor', tags: ['cooking', 'frugal', 'silly'] }),
  q('food-13', 'food', 'Street-food lunch', 'Find a market or food stall and order something you have never eaten. Ask the seller how it is made.', { energy: 2, budget: 1, minutes: 60, boldness: 2, setting: 'outdoor', tags: ['dining', 'culture'] }),
  q('food-14', 'food', 'Take a cooking class', 'Book a one-off class for a dish you always order and never make. Cook it again at home within a week.', { energy: 2, budget: 2, minutes: 180, boldness: 2, setting: 'indoor', tags: ['cooking', 'new-skill'] }),
  q('food-15', 'food', 'Picnic by lot', 'Each person draws one category (salty, sweet, crunchy, drink) and brings only that. Nobody says what they chose until you sit down.', { energy: 2, budget: 1, minutes: 120, boldness: 1, setting: 'outdoor', social: 'group', tags: ['sharing', 'spontaneous'] }),
  q('food-16', 'food', 'Cook from the market', 'Go to a farmers market without a recipe. Buy what looks best and build dinner around it.', { energy: 2, budget: 1, minutes: 150, boldness: 2, tags: ['cooking', 'spontaneous'] }),
  q('food-17', 'food', 'Roll your own pasta', 'Make fresh pasta from flour and eggs. A bottle works if you have no rolling pin.', { energy: 2, budget: 1, minutes: 90, boldness: 1, setting: 'indoor', tags: ['cooking', 'new-skill'] }),
  q('food-18', 'food', 'No-recipe dinner', 'Cook dinner without looking anything up. Taste as you go and write down what you did if it works.', { energy: 2, minutes: 60, boldness: 2, setting: 'indoor', tags: ['cooking', 'challenge'] }),
  q('food-19', 'food', 'Meet the maker', 'Book a tour and tasting at a farm, a dairy, a chocolate maker or a roastery. Ask what usually goes wrong.', { energy: 2, budget: 2, minutes: 150, boldness: 1, tags: ['curious', 'culture'] }),

  // kindness
  q('kind-01', 'kindness', 'Anonymous compliment notes', 'Leave five handwritten compliment notes in public places.', { budget: 0, minutes: 30, boldness: 2, setting: 'either', tags: ['notes', 'public'] }),
  q('kind-02', 'kindness', 'Thank a past teacher', 'Find a teacher or mentor who shaped you and send them a real thank-you message.', { minutes: 20, boldness: 2, setting: 'indoor', tags: ['gratitude', 'writing'] }),
  q('kind-03', 'kindness', 'Litter quest', 'Fill one bag with litter from your favourite outdoor spot.', { energy: 2, minutes: 45, boldness: 1, setting: 'outdoor', tags: ['environment', 'nature'] }),
  q('kind-04', 'kindness', 'Volunteer for an afternoon', 'Sign up for a one-off shift at a food bank, shelter or community garden.', { energy: 2, minutes: 240, boldness: 2, social: 'group', tags: ['community'] }),
  q('kind-05', 'kindness', 'Pay it forward coffee', 'Pay for the next person\'s coffee and leave before they find out.', { budget: 1, minutes: 15, boldness: 2, setting: 'indoor', tags: ['spontaneous', 'public'] }),
  q('kind-06', 'kindness', 'Call someone you miss', 'Phone (not text) someone you have not spoken to in over a year.', { minutes: 30, boldness: 2, setting: 'indoor', tags: ['connection', 'family'] }),
  q('kind-07', 'kindness', 'One-minute voice note', 'Send a friend a voice note about one specific thing you like about them.', { minutes: 5, boldness: 2, tags: ['connection', 'gratitude'] }),
  q('kind-08', 'kindness', 'Write a proper review', 'Write a detailed, kind review for a small local business you like. Name the person who helped you if you can.', { minutes: 10, boldness: 1, tags: ['community', 'writing'] }),
  q('kind-09', 'kindness', 'Help one stranger', 'Hold a door, carry a bag or give directions. Help one stranger today without being asked.', { minutes: 10, boldness: 2, setting: 'outdoor', tags: ['public', 'spontaneous'] }),
  q('kind-10', 'kindness', 'Do the chore nobody likes', 'Do one job someone you live or work with hates, without being asked and without mentioning it.', { energy: 2, minutes: 15, boldness: 1, setting: 'indoor', tags: ['community'] }),
  q('kind-11', 'kindness', 'Give five things away', 'Pick five things in good condition that you no longer use and pass them to someone who will use them.', { energy: 2, minutes: 60, boldness: 1, tags: ['community', 'frugal'] }),
  q('kind-12', 'kindness', 'Stock a food bank shelf', 'Check what your local food bank is short of, buy a small bag of it and drop it off.', { energy: 2, budget: 1, minutes: 60, boldness: 1, tags: ['community'] }),
  q('kind-13', 'kindness', 'Treat someone to dinner', 'Take someone who has helped you out for a meal. Tell them what it is for and pay for both of you.', { budget: 2, minutes: 120, boldness: 2, social: 'group', setting: 'indoor', tags: ['dining', 'gratitude', 'connection'] }),
  q('kind-14', 'kindness', 'Bake and deliver', 'Bake a batch of something simple and take it to two neighbours. Add a note that lists the ingredients.', { energy: 2, budget: 1, minutes: 120, boldness: 2, tags: ['baking', 'community'] }),
  q('kind-15', 'kindness', 'Tell a maker you liked it', 'Write to an author, musician or artist whose work you enjoyed. Say which part stayed with you.', { minutes: 15, boldness: 1, setting: 'indoor', tags: ['writing', 'gratitude'] }),
  q('kind-16', 'kindness', 'Offer two hours', 'Offer a friend two hours of help with anything: babysitting, moving boxes, paperwork.', { energy: 2, minutes: 120, boldness: 1, tags: ['connection', 'community'] }),
  q('kind-17', 'kindness', 'Book for a stranger', 'Put a book you loved in a little free library or a book swap, with a note inside about why you liked it.', { minutes: 30, boldness: 1, tags: ['books', 'notes'] }),
  q('kind-18', 'kindness', 'Enter a charity run', 'Sign up for a charity 5K and walk or run it. Ask five people to sponsor you.', { energy: 3, budget: 2, minutes: 120, boldness: 2, setting: 'outdoor', tags: ['sport', 'community'] }),

  // learning
  q('learn-01', 'learning', 'Learn 20 words of a new language', 'Pick a language you know nothing of and learn to introduce yourself and order food.', { minutes: 45, boldness: 1, setting: 'indoor', tags: ['language', 'culture'] }),
  q('learn-02', 'learning', 'Teach-back challenge', 'Watch a lecture on a topic you know nothing about, then explain it to a friend in five minutes.', { minutes: 60, boldness: 2, social: 'either', setting: 'indoor', tags: ['curious', 'teaching'] }),
  q('learn-03', 'learning', 'Museum speedrun', 'Visit a museum and find the one object you think is most underrated. Learn everything about it.', { energy: 2, budget: 1, minutes: 120, boldness: 1, setting: 'indoor', tags: ['culture', 'curious'] }),
  q('learn-04', 'learning', 'Fix something broken', 'Repair an item you were going to throw away using a tutorial.', { minutes: 60, boldness: 1, setting: 'indoor', tags: ['making', 'frugal'] }),
  q('learn-05', 'learning', 'Star-gazing session', 'Learn three constellations and find them in the night sky.', { minutes: 60, boldness: 1, setting: 'outdoor', tags: ['night', 'science'] }),
  q('learn-06', 'learning', 'Interview an expert', 'Ask someone with a job you find fascinating for a 20-minute chat.', { minutes: 45, boldness: 3, tags: ['connection', 'curious'] }),
  q('learn-07', 'learning', 'Learn a card trick', 'Master one card trick well enough to fool a friend.', { minutes: 45, boldness: 1, setting: 'indoor', tags: ['new-skill', 'silly'] }),
  q('learn-08', 'learning', 'Where words come from', 'Look up the origin of three words you used today. Tell someone the best one.', { minutes: 10, boldness: 1, tags: ['language', 'curious'] }),
  q('learn-09', 'learning', 'Read the plaque', 'Stop at a plaque, statue or old building you always walk past and find out its story.', { minutes: 15, boldness: 1, setting: 'outdoor', tags: ['culture', 'explore'] }),
  q('learn-10', 'learning', 'Map from memory', 'Draw a map of your neighbourhood from memory, then compare it with a real map.', { minutes: 15, boldness: 1, setting: 'indoor', tags: ['curious', 'drawing'] }),
  q('learn-11', 'learning', 'How does it work?', 'Pick something you use every day (a zip, a lock, a toaster) and find out exactly how it works.', { minutes: 15, boldness: 1, setting: 'indoor', tags: ['science', 'curious'] }),
  q('learn-12', 'learning', 'First lesson of a free course', 'Find a free online course on something you know nothing about and finish the first lesson today.', { minutes: 60, boldness: 1, setting: 'indoor', tags: ['curious', 'new-skill'] }),
  q('learn-13', 'learning', 'Second-hand book roulette', 'In a second-hand bookshop, buy a book on a subject you never read about. Read the first chapter the same day.', { budget: 1, minutes: 90, boldness: 1, setting: 'indoor', tags: ['books', 'curious'] }),
  q('learn-14', 'learning', 'Hands-on workshop', 'Book a one-day or half-day workshop in something practical: woodwork, bike repair, sewing. Bring home what you make or fix.', { energy: 2, budget: 2, minutes: 240, boldness: 2, setting: 'indoor', tags: ['making', 'new-skill'] }),
  q('learn-15', 'learning', 'Learn the basics of first aid', 'Work through a free first-aid guide from a recognised organisation, then look up when the next hands-on course near you is.', { minutes: 60, boldness: 1, setting: 'indoor', tags: ['new-skill', 'community'] }),
  q('learn-16', 'learning', 'Write your name in Morse code', 'Learn the Morse letters in your name and tap it out until a friend can write it down correctly.', { minutes: 30, boldness: 1, setting: 'indoor', tags: ['language', 'silly'] }),
  q('learn-17', 'learning', 'Ask about the family tree', 'Ask your oldest relative for three names you have never heard and write down a story about each.', { minutes: 60, boldness: 1, setting: 'indoor', tags: ['family', 'curious'] }),
  q('learn-18', 'learning', 'Grow a crystal', 'Dissolve as much salt as you can in hot water, hang a string in the jar and check it daily for a week.', { budget: 1, minutes: 30, boldness: 1, setting: 'indoor', tags: ['science', 'making'] }),
  q('learn-19', 'learning', 'Night at the planetarium', 'Book a planetarium show or a public observatory evening. Come with one question and ask it.', { energy: 2, budget: 2, minutes: 120, boldness: 1, tags: ['science', 'night'] }),

  // outdoors
  q('out-01', 'outdoors', 'Wild swim', 'Find a safe, known swimming spot and take a dip in natural water.', { energy: 3, minutes: 90, boldness: 3, setting: 'outdoor', tags: ['water', 'nature'] }),
  q('out-02', 'outdoors', 'Tree identification walk', 'Identify ten different trees in your neighbourhood using an app or guide.', { energy: 2, minutes: 60, boldness: 1, setting: 'outdoor', tags: ['nature', 'science'] }),
  q('out-03', 'outdoors', 'Cloud-watching hour', 'Lie on the grass and spot five shapes in the clouds. No phone.', { minutes: 30, boldness: 1, setting: 'outdoor', tags: ['calm', 'nature'] }),
  q('out-04', 'outdoors', 'Summit a local hill', 'Find the highest point within cycling distance and get to the top.', { energy: 3, minutes: 180, boldness: 2, setting: 'outdoor', tags: ['views', 'sport'] }),
  q('out-05', 'outdoors', 'Plant something', 'Plant a seed, a herb or a tree and commit to keeping it alive for a month.', { budget: 1, minutes: 30, boldness: 1, setting: 'outdoor', tags: ['gardening', 'nature'] }),
  q('out-06', 'outdoors', 'Barefoot grass walk', 'Walk barefoot on grass for fifteen minutes and notice every texture.', { minutes: 15, boldness: 1, setting: 'outdoor', tags: ['calm', 'mindful'] }),
  q('out-07', 'outdoors', 'Bike to somewhere new', 'Cycle to a town or neighbourhood you have never visited.', { energy: 3, minutes: 180, boldness: 2, setting: 'outdoor', tags: ['sport', 'explore'] }),
  q('out-08', 'outdoors', 'Sky check', 'Step outside and find the moon, the wind direction and one bird. Write all three down.', { minutes: 10, boldness: 1, setting: 'outdoor', tags: ['nature', 'calm'] }),
  q('out-09', 'outdoors', 'Ten minutes under a tree', 'Sit under a tree for ten minutes and count every living thing you can spot.', { minutes: 10, boldness: 1, setting: 'outdoor', tags: ['nature', 'mindful'] }),
  q('out-10', 'outdoors', 'Catch the sunset', 'Look up today\'s sunset time and be outside for it, wherever you are.', { minutes: 15, boldness: 1, setting: 'outdoor', tags: ['views', 'calm'] }),
  q('out-11', 'outdoors', 'Windowsill regrow', 'Put a spring onion, celery or lettuce base in a jar of water on a windowsill and watch it regrow.', { minutes: 5, boldness: 1, setting: 'indoor', tags: ['gardening', 'nature'] }),
  q('out-12', 'outdoors', 'Follow the water', 'Find the nearest stream, river or canal and walk along it for an hour. Note where it comes from and where it goes.', { energy: 2, minutes: 75, boldness: 1, setting: 'outdoor', tags: ['nature', 'explore'] }),
  q('out-13', 'outdoors', 'Visit a botanical garden', 'Go to a botanical garden or nature reserve and find the strangest plant in it. Learn its name.', { energy: 2, budget: 1, minutes: 120, boldness: 1, setting: 'outdoor', tags: ['nature', 'curious'] }),
  q('out-14', 'outdoors', 'Rent a boat', 'Hire a kayak, paddleboard or rowing boat for an hour. Wear a life jacket and stay where the hire place tells you to.', { energy: 3, budget: 2, minutes: 120, boldness: 2, setting: 'outdoor', tags: ['water', 'sport'] }),
  q('out-15', 'outdoors', 'Breakfast at sunrise', 'Pack breakfast the night before and eat it outside while the sun comes up.', { energy: 2, minutes: 75, boldness: 2, setting: 'outdoor', tags: ['early', 'views'] }),
  q('out-16', 'outdoors', 'Follow the tracks', 'Look for animal tracks in mud, sand or snow. Photograph three and work out what made them.', { energy: 2, minutes: 90, boldness: 1, setting: 'outdoor', tags: ['nature', 'curious'] }),
  q('out-17', 'outdoors', 'Comb the beach', 'Walk a shoreline, a river or a lake edge and collect five things with a story. Leave anything living where it is.', { energy: 2, minutes: 60, boldness: 1, setting: 'outdoor', tags: ['water', 'nature'] }),
  q('out-18', 'outdoors', 'Fly a kite', 'Get or make a kite and keep it up for five minutes. Stay away from power lines and roads.', { energy: 2, budget: 1, minutes: 60, boldness: 1, setting: 'outdoor', tags: ['silly', 'sport'] }),
  q('out-19', 'outdoors', 'Ride a horse', 'Book a beginner ride at a local stable. Ask for the calmest horse and its life story.', { energy: 3, budget: 2, minutes: 120, boldness: 3, setting: 'outdoor', tags: ['nature', 'new-skill'] }),

  // social
  q('soc-01', 'social', 'Host a themed potluck', 'Invite friends for a potluck where every dish must fit a silly theme.', { energy: 2, budget: 1, minutes: 180, boldness: 2, social: 'group', setting: 'indoor', tags: ['hosting', 'food'] }),
  q('soc-02', 'social', 'Talk to a stranger', 'Start a genuine conversation with a stranger and learn one surprising thing about them.', { minutes: 15, boldness: 3, social: 'group', tags: ['connection', 'public'] }),
  q('soc-03', 'social', 'Join a local club for one night', 'Attend a meetup, board-game night or running club you have never been to.', { energy: 2, budget: 1, minutes: 120, boldness: 3, social: 'group', tags: ['community', 'new-people'] }),
  q('soc-04', 'social', 'Letter to future friends', 'Write a postcard to three friends and actually post them.', { budget: 1, minutes: 30, boldness: 1, setting: 'indoor', tags: ['writing', 'connection'] }),
  q('soc-05', 'social', 'Skill swap', 'Trade an hour teaching something you know for an hour learning from a friend.', { minutes: 120, boldness: 2, social: 'group', tags: ['teaching', 'new-skill'] }),
  q('soc-06', 'social', 'Trivia night underdogs', 'Assemble an unlikely team and enter a pub quiz.', { energy: 2, budget: 1, minutes: 150, boldness: 2, social: 'group', setting: 'indoor', tags: ['games', 'new-people'] }),
  q('soc-07', 'social', 'Group photo walk', 'Invite two friends to a photo walk; each of you picks a theme.', { energy: 2, minutes: 90, boldness: 1, social: 'group', setting: 'outdoor', tags: ['photography', 'explore'] }),
  q('soc-08', 'social', 'Ask a real question', 'Instead of "how are you", ask someone a real question today and listen to the whole answer.', { minutes: 10, boldness: 2, tags: ['connection'] }),
  q('soc-09', 'social', 'Learn a name', 'Learn the name of someone you see often but never talk to: a barista, a neighbour, a security guard.', { minutes: 5, boldness: 2, tags: ['community', 'new-people'] }),
  q('soc-10', 'social', 'Group-chat photo prompt', 'Post a prompt in a group chat ("show me the view from where you are") and get everyone to reply.', { minutes: 5, boldness: 1, setting: 'indoor', tags: ['connection', 'games'] }),
  q('soc-11', 'social', 'Say the compliment out loud', 'Give a stranger a genuine, specific compliment about something they chose, like a book, a jacket or a dog\'s name.', { minutes: 5, boldness: 3, tags: ['public', 'new-people'] }),
  q('soc-12', 'social', 'Board-game swap night', 'Ask each friend to bring one game the others have not played. Play one round of each.', { minutes: 150, boldness: 1, social: 'group', setting: 'indoor', tags: ['games', 'hosting'] }),
  q('soc-13', 'social', 'Coffee with an almost-friend', 'Invite someone you like but barely know for a coffee. Ask them more than you tell them.', { budget: 1, minutes: 60, boldness: 2, social: 'group', setting: 'indoor', tags: ['connection', 'new-people'] }),
  q('soc-14', 'social', 'See something live', 'Get tickets with a friend for a band, play or comedian neither of you has heard of.', { energy: 2, budget: 2, minutes: 180, boldness: 2, social: 'group', setting: 'indoor', tags: ['culture', 'music'] }),
  q('soc-15', 'social', 'Slideshow night', 'Invite friends to give a five-minute slideshow each on a subject nobody asked about.', { minutes: 120, boldness: 2, social: 'group', setting: 'indoor', tags: ['hosting', 'silly'] }),
  q('soc-16', 'social', 'Clothes swap', 'Everyone brings three things they no longer wear. Swap, try on and donate what is left.', { energy: 2, minutes: 120, boldness: 1, social: 'group', setting: 'indoor', tags: ['hosting', 'frugal'] }),
  q('soc-17', 'social', 'Dress each other', 'Go to a second-hand shop with a friend and a small budget. Pick an outfit for each other and wear it to lunch.', { energy: 2, budget: 1, minutes: 150, boldness: 3, social: 'group', tags: ['silly', 'public'] }),
  q('soc-18', 'social', 'Shared playlist, live', 'Everyone adds two songs to one playlist. Listen together and guess who picked what.', { minutes: 60, boldness: 1, social: 'group', setting: 'indoor', tags: ['music', 'games'] }),
  q('soc-19', 'social', 'Private karaoke', 'Rent a karaoke room with friends. Everyone sings one song they are bad at.', { energy: 2, budget: 2, minutes: 120, boldness: 3, social: 'group', setting: 'indoor', tags: ['performance', 'silly'] }),

  // urban
  q('urb-01', 'urban', 'Tourist in your own city', 'Do the most touristy thing in your city that you have always skipped.', { energy: 2, budget: 2, minutes: 180, boldness: 1, setting: 'outdoor', tags: ['explore', 'culture'] }),
  q('urb-02', 'urban', 'Street-art safari', 'Hunt down five murals or pieces of street art and find out who made them.', { energy: 2, minutes: 90, boldness: 1, setting: 'outdoor', tags: ['art', 'explore'] }),
  q('urb-03', 'urban', 'Library card adventure', 'Get a library card and borrow a book from the section you visit least.', { minutes: 45, boldness: 1, setting: 'indoor', tags: ['books', 'curious'] }),
  q('urb-04', 'urban', 'Rooftop or skyline hunt', 'Find a publicly accessible place with a view over the city at golden hour.', { energy: 2, minutes: 60, boldness: 2, setting: 'outdoor', tags: ['views', 'explore'] }),
  q('urb-05', 'urban', 'Eat on a street you have never walked', 'Pick a street on the map you have never set foot on and eat lunch there.', { energy: 2, budget: 1, minutes: 90, boldness: 2, setting: 'outdoor', tags: ['dining', 'explore'] }),
  q('urb-06', 'urban', 'Ride a line end to end', 'Ride a transit line from first stop to last and get off once halfway.', { budget: 1, minutes: 120, boldness: 2, setting: 'either', tags: ['spontaneous', 'explore'] }),
  q('urb-07', 'urban', 'Look up', 'Walk one street looking only above the shop fronts. Find three details you never noticed.', { energy: 2, minutes: 15, boldness: 1, setting: 'outdoor', tags: ['explore', 'art'] }),
  q('urb-08', 'urban', 'The long way home', 'Go home by a route you have never taken, even if it adds five minutes.', { energy: 2, minutes: 15, boldness: 1, setting: 'outdoor', tags: ['explore', 'spontaneous'] }),
  q('urb-09', 'urban', 'The smallest shop', 'Find the smallest shop or kiosk near you. Buy something small or ask what sells best.', { budget: 1, minutes: 15, boldness: 2, tags: ['explore', 'new-people'] }),
  q('urb-10', 'urban', 'Platform stories', 'At your next station or stop, people-watch for ten minutes and write one stranger\'s imagined backstory.', { minutes: 10, boldness: 1, tags: ['writing', 'curious'] }),
  q('urb-11', 'urban', 'One free thing on today', 'Look up a free event in your city today (a talk, an exhibition, a concert) and go to it.', { energy: 2, minutes: 90, boldness: 2, tags: ['culture', 'spontaneous'] }),
  q('urb-12', 'urban', 'Flea-market challenge', 'Go to a flea market with a tiny fixed budget and find the best story, not the best bargain. Ask the seller about it.', { energy: 2, budget: 1, minutes: 90, boldness: 2, setting: 'outdoor', tags: ['explore', 'new-people'] }),
  q('urb-13', 'urban', 'Guided tour at home', 'Book a guided tour of your own city on a subject you know little about: ghosts, food, architecture.', { energy: 2, budget: 2, minutes: 150, boldness: 1, setting: 'outdoor', tags: ['culture', 'explore'] }),
  q('urb-14', 'urban', 'Solo date', 'Take yourself out for a coffee, a bookshop and a walk. Keep your phone in your pocket.', { budget: 1, minutes: 120, boldness: 2, social: 'solo', tags: ['calm', 'explore'] }),
  q('urb-15', 'urban', 'Station to station', 'Get off one stop early and walk to the next station. Find one thing you would show a visitor.', { energy: 2, minutes: 45, boldness: 1, setting: 'outdoor', tags: ['explore', 'views'] }),
  q('urb-16', 'urban', 'Headphones in a gallery', 'Visit a free gallery, pick one song for each of five works and play it while you look.', { minutes: 90, boldness: 1, setting: 'indoor', tags: ['art', 'music'] }),
  q('urb-17', 'urban', 'Oldest place in town', 'Find the oldest café, shop or bar in your city. Order something and ask how long the staff have been there.', { energy: 2, budget: 1, minutes: 75, boldness: 2, tags: ['culture', 'new-people'] }),
  q('urb-18', 'urban', 'City from the water', 'Take a boat trip through or past your city and find three things you can only see from there.', { budget: 2, minutes: 120, boldness: 1, setting: 'outdoor', tags: ['views', 'water'] }),

  // wellness
  q('well-01', 'wellness', 'Digital sunset', 'Switch off all screens two hours before bed and do something analogue.', { minutes: 120, boldness: 2, setting: 'indoor', tags: ['calm', 'mindful'] }),
  q('well-02', 'wellness', 'Cold shower finish', 'End your shower with 60 seconds of cold water. Notice how you feel.', { minutes: 5, boldness: 2, setting: 'indoor', tags: ['challenge', 'body'] }),
  q('well-03', 'wellness', 'Silent walk', 'Walk for 30 minutes with no music, podcast or phone. Count the sounds you hear.', { energy: 2, minutes: 30, boldness: 1, setting: 'outdoor', tags: ['mindful', 'calm'] }),
  q('well-04', 'wellness', 'Try a new class', 'Drop into a yoga, pilates, dance or tai chi class for the first time.', { energy: 2, budget: 1, minutes: 75, boldness: 2, social: 'group', setting: 'indoor', tags: ['body', 'new-skill'] }),
  q('well-05', 'wellness', 'Gratitude jar', 'Write down 20 things you are grateful for and put them in a jar.', { minutes: 20, boldness: 1, setting: 'indoor', tags: ['gratitude', 'mindful'] }),
  q('well-06', 'wellness', 'Dance like nobody is watching', 'Play three songs and dance to all of them, start to finish.', { energy: 2, minutes: 15, boldness: 1, setting: 'indoor', tags: ['body', 'silly'] }),
  q('well-07', 'wellness', 'Breathwork break', 'Try ten minutes of box breathing in a place you have never sat before.', { minutes: 10, boldness: 1, tags: ['calm', 'mindful'] }),
  q('well-08', 'wellness', 'Ten-minute stretch', 'Follow a ten-minute stretching routine. A desk or a sofa is fine.', { energy: 2, minutes: 10, boldness: 1, setting: 'indoor', tags: ['body', 'calm'] }),
  q('well-09', 'wellness', 'Phone in another room', 'Put your phone in another room for 15 minutes and do nothing on purpose.', { minutes: 15, boldness: 2, setting: 'indoor', tags: ['calm', 'mindful'] }),
  q('well-10', 'wellness', 'Body scan', 'Lie down and slowly move your attention from your toes to your head over ten minutes.', { minutes: 10, boldness: 1, setting: 'indoor', tags: ['mindful', 'calm'] }),
  q('well-11', 'wellness', 'Slow lap of the block', 'Walk once around the block at half your normal speed. Notice every smell.', { minutes: 15, boldness: 1, setting: 'outdoor', tags: ['mindful', 'calm'] }),
  q('well-12', 'wellness', 'One album, start to finish', 'Lie down, play an album you love and do nothing else until it ends.', { minutes: 45, boldness: 1, setting: 'indoor', tags: ['calm', 'music'] }),
  q('well-13', 'wellness', 'Swim some slow lengths', 'Go to a public pool and swim slowly for 20 minutes. Count breaths instead of lengths.', { energy: 2, budget: 1, minutes: 75, boldness: 1, setting: 'indoor', tags: ['body', 'water'] }),
  q('well-14', 'wellness', 'Spa afternoon', 'Book a sauna, thermal bath or massage. Leave your phone in the locker the whole time.', { budget: 2, minutes: 150, boldness: 1, setting: 'indoor', tags: ['calm', 'body'] }),
  q('well-15', 'wellness', 'Forest hour', 'Spend an hour among trees with no destination. Stop whenever something catches your eye.', { energy: 1, minutes: 75, boldness: 1, setting: 'outdoor', tags: ['nature', 'mindful'] }),
  q('well-16', 'wellness', 'Skip like a kid', 'Skip with a rope in three rounds of one minute, with rests. Count your longest run.', { energy: 3, budget: 1, minutes: 15, boldness: 1, tags: ['body', 'silly'] }),
  q('well-17', 'wellness', 'Clear one drawer', 'Empty one drawer, wipe it and put back only what you use.', { energy: 2, minutes: 30, boldness: 1, setting: 'indoor', tags: ['calm', 'challenge'] }),
  q('well-18', 'wellness', 'Puzzle and a pot of tea', 'Do a crossword, a sudoku or a jigsaw with a pot of tea and nothing playing in the background.', { minutes: 45, boldness: 1, setting: 'indoor', tags: ['calm', 'games'] }),
  q('well-19', 'wellness', 'Sound bath', 'Book a sound bath or a guided relaxation session. Lie down and let someone else run the hour.', { budget: 2, minutes: 90, boldness: 2, setting: 'indoor', tags: ['calm', 'mindful'] }),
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

// Seasonal quests: picked only in their season, a week early on Explorer.
// Seasons are meteorological and flip south of the equator.
BASE.push(
  q('sea-win-01', 'food', 'Make a hot drink from scratch', 'Make hot chocolate, mulled cider or spiced tea from real ingredients, no packets. Drink it somewhere with a view of the cold.', { energy: 1, budget: 1, minutes: 30, setting: 'indoor', tags: ['cooking', 'calm'], seasons: ['winter'] }),
  q('sea-win-02', 'outdoors', 'Catch the first light', 'Winter sunrises come late. Be outside for one, with a warm drink, and stay until the sky turns blue.', { energy: 2, minutes: 45, boldness: 2, setting: 'outdoor', tags: ['nature', 'mindful'], seasons: ['winter'] }),
  q('sea-spr-01', 'outdoors', 'Find five signs of spring', 'Walk until you have found five signs of spring: buds, blossom, birdsong, a bee, new shoots. Photograph each one.', { energy: 2, minutes: 45, setting: 'outdoor', tags: ['nature', 'explore'], seasons: ['spring'] }),
  q('sea-spr-02', 'kindness', 'Swap seeds or cuttings', 'Offer seeds or plant cuttings to a neighbour or a local group, and take some of theirs.', { energy: 1, minutes: 45, boldness: 2, social: 'either', tags: ['gardening', 'community'], seasons: ['spring'] }),
  q('sea-sum-01', 'outdoors', 'Watch the sun set from up high', 'Find the highest public spot you can reach and watch the whole sunset from it.', { energy: 2, minutes: 90, boldness: 1, setting: 'outdoor', tags: ['nature', 'views'], seasons: ['summer'] }),
  q('sea-sum-02', 'social', 'Picnic with one rule', 'Hold a picnic with friends where every dish must be one colour. Bring a blanket and a game.', { energy: 1, budget: 1, minutes: 120, boldness: 1, social: 'group', setting: 'outdoor', tags: ['hosting', 'silly'], seasons: ['summer'] }),
  q('sea-aut-01', 'creative', 'Make something from fallen leaves', 'Collect fallen leaves in as many colours as you can and make a picture, a garland or a pressed-leaf card.', { energy: 1, minutes: 45, setting: 'either', tags: ['drawing', 'nature'], seasons: ['autumn'] }),
  q('sea-aut-02', 'food', 'Cook with something in season', 'Buy one ingredient that is in season right now (squash, apples, mushrooms) and cook a dish you have never made with it.', { energy: 2, budget: 1, minutes: 90, boldness: 2, setting: 'indoor', tags: ['cooking'], seasons: ['autumn'] }),
);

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
