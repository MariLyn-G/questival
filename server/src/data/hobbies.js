// Hobby ideas: things to keep doing, unlike quests, which are done once. They
// are for browsing only, so they have no XP and never enter the daily picks.
//
// category: same as quests. budget: cost to get started, on the same scale as
// quests (0 = free, 1 = under ~$15, 2 = more). `hours` is a comfortable amount
// of time a week, and `firstStep` is something you can do this week.
//
// The first hobby of each category is what the landing page shows, so those
// alternate between free and paid.

const h = (id, category, title, why, firstStep, budget, hours) => ({ id, category, title, why, firstStep, budget, hours });

export const HOBBIES = [
  h('hob-geocaching', 'adventure', 'Geocaching', 'A worldwide treasure hunt with caches hidden in ordinary places.', 'Install a free geocaching app and find the cache closest to home.', 0, 2),
  h('hob-orienteering', 'adventure', 'Orienteering', 'Finding your way with a map and compass, at a walk or a run.', 'Look up a local club and ask about its next beginner course.', 1, 2),
  h('hob-climbing', 'adventure', 'Indoor climbing', 'Part workout, part puzzle. Most gyms rent shoes.', 'Book a beginner session at a climbing gym.', 2, 3),

  h('hob-crochet', 'creative', 'Crochet', 'One hook, one ball of yarn, and something finished in a few evenings.', 'Get a 5 mm hook and light-coloured yarn, then make a simple square.', 1, 3),
  h('hob-sketching', 'creative', 'Sketching', 'Any pen and any paper will do, and you can do it anywhere.', 'Draw one object on your table for ten minutes, three days in a row.', 0, 2),
  h('hob-phone-photography', 'creative', 'Phone photography', 'You already carry the camera. The skill is in looking.', 'Take one photo a day for a week using only natural light.', 0, 2),
  h('hob-pottery', 'creative', 'Pottery', 'Slow, messy, and you eat breakfast out of the results.', 'Book one taster class before you commit to a course.', 2, 3),

  h('hob-home-coffee', 'food', 'Home coffee brewing', 'Small changes in grind, time and water make a difference you can taste.', 'Get a hand grinder and a pour-over cone, then brew the same beans three ways.', 2, 2),
  h('hob-new-recipes', 'food', 'Cooking one new dish a week', 'After a year you have about 50 dishes you didn\'t know before.', 'Pick a dish that uses what is already in your kitchen.', 0, 2),
  h('hob-sourdough', 'food', 'Baking sourdough', 'Flour, water, salt and patience. The starter is a small pet.', 'Mix equal weights of flour and water in a jar and feed it daily for a week.', 1, 3),

  h('hob-volunteering', 'kindness', 'Volunteering', 'Regular people, a fixed time, and work someone needs done.', 'Ask one local charity what help it is short of this month.', 0, 3),
  h('hob-letter-writing', 'kindness', 'Writing letters', 'Slow post is rare now, so people keep it.', 'Buy stamps and write one page to someone who doesn\'t expect it.', 1, 1),
  h('hob-gift-sewing', 'kindness', 'Sewing gifts', 'Bags, cushions and toys made for one particular person.', 'Try a beginner class with machines provided before you buy one.', 2, 3),

  h('hob-chess', 'learning', 'Chess', 'You can play free online, or face to face with a cheap set.', 'Get a basic set and play three games against the same person.', 1, 2),
  h('hob-language', 'learning', 'Learning a language', 'Fifteen minutes a day adds up, and free apps and podcasts cover the basics.', 'Learn to introduce yourself, then say it out loud to someone.', 0, 2),
  h('hob-stargazing', 'learning', 'Stargazing', 'Your eyes are enough to start. The sky changes through the year.', 'Find three constellations on the next clear night.', 0, 1),
  h('hob-instrument', 'learning', 'Playing an instrument', 'A ukulele or a second-hand keyboard is enough for real songs.', 'Learn three chords and one song that uses them.', 2, 3),

  h('hob-cycling', 'outdoors', 'Cycling', 'You see more than from a car and get further than on foot.', 'Rent a bike for a day before you buy one.', 2, 3),
  h('hob-birdwatching', 'outdoors', 'Birdwatching', 'It works in a park, on a balcony or from a bus stop.', 'List every bird you can identify in 20 minutes outside.', 0, 2),
  h('hob-hiking', 'outdoors', 'Hiking', 'Start with short marked trails in the shoes you have.', 'Walk one marked trail of about 5 km and tell someone your route.', 0, 4),
  h('hob-herb-garden', 'outdoors', 'Growing herbs', 'A sunny windowsill is enough space.', 'Plant basil or mint in one pot and water it when the top feels dry.', 1, 1),

  h('hob-running-group', 'social', 'Running with a group', 'Many groups are free and have a slow pace for beginners.', 'Find a free local group and tell them it is your first time.', 0, 2),
  h('hob-pub-quiz', 'social', 'Quiz nights', 'The same table, the same people, a different subject you know nothing about.', 'Get three people together and enter the next quiz near you.', 1, 2),
  h('hob-partner-dance', 'social', 'Partner dancing', 'Salsa, swing or tango. Beginner classes usually rotate partners, so you can go alone.', 'Go to one beginner class and stay for the practice after it.', 2, 3),

  h('hob-museums', 'urban', 'Visiting small museums', 'The odd ones are the best, and some have free days.', 'List five museums near you that you have never entered. Start with the smallest.', 1, 2),
  h('hob-city-walks', 'urban', 'Walking every street', 'Pick an area and walk all of it, marking off streets on a map.', 'Print or screenshot a map of your neighbourhood and do the first ten streets.', 0, 2),
  h('hob-film-photography', 'urban', 'Film photography', 'A roll has 24 or 36 shots, so you look harder before each one.', 'Get a second-hand camera and one roll, and shoot it all in one neighbourhood.', 2, 2),

  h('hob-swimming', 'wellness', 'Swimming', 'Easy on the joints, and no phone in the water.', 'Look up your pool\'s lane times and pass price, and go twice before buying a pass.', 2, 2),
  h('hob-journaling', 'wellness', 'Journaling', 'A few lines a day, in any notebook you already have.', 'Write three sentences before bed for a week.', 0, 1),
  h('hob-meditation', 'wellness', 'Meditation', 'Ten minutes, a chair and nothing to buy.', 'Sit for five minutes at the same time each day this week.', 0, 1),
  h('hob-home-yoga', 'wellness', 'Yoga at home', 'Free videos cover the basics. A mat is the only thing worth buying.', 'Get a basic mat and follow one 20-minute beginner video.', 1, 2),
];
