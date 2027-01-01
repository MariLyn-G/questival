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
  h('hob-letterboxing', 'adventure', 'Letterboxing', 'Like geocaching, with clues to solve and a hand-carved stamp waiting in the box.', 'Look up a letterboxing site and read the clues for one box near you.', 0, 2),
  h('hob-metal-detecting', 'adventure', 'Metal detecting', 'Mostly bottle tops, sometimes a coin with a date on it.', 'Check the local rules and ask the landowner first, then rent or borrow a detector for a day.', 2, 3),
  h('hob-skateboarding', 'adventure', 'Skateboarding', 'Progress is easy to see: first you roll, then you turn.', 'Borrow a board and a helmet and practise standing and rolling on flat ground.', 2, 3),
  h('hob-disc-golf', 'adventure', 'Disc golf', 'Golf with a frisbee. Many courses are in public parks and free to play.', 'Find a course near you and play nine holes with one cheap disc.', 1, 2),
  h('hob-kite-flying', 'adventure', 'Kite flying', 'A simple kite will do, and it gets you to the windiest open spaces around.', 'Pick a day with a steady breeze and a field far from power lines.', 1, 1),

  h('hob-crochet', 'creative', 'Crochet', 'One hook, one ball of yarn, and something finished in a few evenings.', 'Get a 5 mm hook and light-coloured yarn, then make a simple square.', 1, 3),
  h('hob-sketching', 'creative', 'Sketching', 'Any pen and any paper will do, and you can do it anywhere.', 'Draw one object on your table for ten minutes, three days in a row.', 0, 2),
  h('hob-phone-photography', 'creative', 'Phone photography', 'You already carry the camera. The skill is in looking.', 'Take one photo a day for a week using only natural light.', 0, 2),
  h('hob-pottery', 'creative', 'Pottery', 'Slow, messy, and you eat breakfast out of the results.', 'Book one taster class before you commit to a course.', 2, 3),
  h('hob-origami', 'creative', 'Origami', 'One sheet of paper, no glue, and hundreds of models to learn.', 'Fold a crane from any square piece of paper, then fold it again faster.', 0, 1),
  h('hob-creative-writing', 'creative', 'Writing short stories', 'A story can be 300 words long and still have an ending.', 'Write one page that starts with something you overheard this week.', 0, 2),
  h('hob-embroidery', 'creative', 'Embroidery', 'Needle, thread and a hoop. It also hides holes in old clothes.', 'Learn the back stitch and sew your initials on a piece of cloth.', 1, 2),
  h('hob-watercolour', 'creative', 'Watercolour painting', 'The water does half the work, and not always the half you wanted.', 'Get a small student set and paint the same piece of fruit three times.', 1, 2),
  h('hob-block-printing', 'creative', 'Block printing', 'Carve once, print as many cards and tote bags as you like.', 'Book a beginner lino workshop, or get a starter kit and cut a simple leaf.', 2, 2),

  h('hob-home-coffee', 'food', 'Home coffee brewing', 'Small changes in grind, time and water make a difference you can taste.', 'Get a hand grinder and a pour-over cone, then brew the same beans three ways.', 2, 2),
  h('hob-new-recipes', 'food', 'Cooking one new dish a week', 'After a year you have about 50 dishes you didn\'t know before.', 'Pick a dish that uses what is already in your kitchen.', 0, 2),
  h('hob-sourdough', 'food', 'Baking sourdough', 'Flour, water, salt and patience. The starter is a small pet.', 'Mix equal weights of flour and water in a jar and feed it daily for a week.', 1, 3),
  h('hob-fermenting', 'food', 'Fermenting vegetables', 'Cabbage and salt turn into sauerkraut with almost no work from you.', 'Follow a tested recipe for one small jar and taste it after a week.', 1, 1),
  h('hob-tea-tasting', 'food', 'Tea tasting', 'The same plant gives you green, black, white and oolong.', 'Brew two teas side by side and write three words about each.', 1, 1),
  h('hob-pasta-making', 'food', 'Making fresh pasta', 'Flour and eggs, then a hundred shapes to learn.', 'Make one batch by hand before you think about buying a machine.', 1, 2),
  h('hob-cake-decorating', 'food', 'Cake decorating', 'Your practice pieces get eaten, so nothing is wasted.', 'Pipe one border on baking paper until it looks even, then try it on a cake.', 2, 2),
  h('hob-recipe-archive', 'food', 'Collecting family recipes', 'Most of them live in someone\'s head and nobody has written them down.', 'Ask one relative for one dish and write down every step they skip.', 0, 1),

  h('hob-volunteering', 'kindness', 'Volunteering', 'Regular people, a fixed time, and work someone needs done.', 'Ask one local charity what help it is short of this month.', 0, 3),
  h('hob-letter-writing', 'kindness', 'Writing letters', 'Slow post is rare now, so people keep it.', 'Buy stamps and write one page to someone who doesn\'t expect it.', 1, 1),
  h('hob-gift-sewing', 'kindness', 'Sewing gifts', 'Bags, cushions and toys made for one particular person.', 'Try a beginner class with machines provided before you buy one.', 2, 3),
  h('hob-tutoring', 'kindness', 'Tutoring or mentoring', 'An hour of your attention can fix a month of confusion.', 'Ask a local school, library or charity whether it needs volunteers in your subject.', 0, 2),
  h('hob-community-garden', 'kindness', 'Community gardening', 'You get vegetables, neighbours and dirty hands.', 'Visit the nearest shared garden and ask when people usually meet.', 0, 3),
  h('hob-citizen-science', 'kindness', 'Citizen science', 'Counting birds or sorting photos gives researchers data they can use.', 'Join one online project and classify your first 20 images.', 0, 1),
  h('hob-litter-group', 'kindness', 'Litter picking with a group', 'An hour together makes a difference you can see on the way home.', 'Join one clean-up near you, or ask two neighbours to start one.', 0, 1),
  h('hob-animal-care', 'kindness', 'Helping at an animal shelter', 'Dogs need walking and cats need company, whatever the weather.', 'Ask the nearest shelter what its volunteers do and whether it trains beginners.', 0, 3),
  h('hob-toy-knitting', 'kindness', 'Knitting for charity', 'Many charities publish patterns for the hats and blankets they need.', 'Find a charity that wants knitted items and read its pattern before buying yarn.', 1, 3),

  h('hob-chess', 'learning', 'Chess', 'You can play free online, or face to face with a cheap set.', 'Get a basic set and play three games against the same person.', 1, 2),
  h('hob-language', 'learning', 'Learning a language', 'Fifteen minutes a day adds up, and free apps and podcasts cover the basics.', 'Learn to introduce yourself, then say it out loud to someone.', 0, 2),
  h('hob-stargazing', 'learning', 'Stargazing', 'Your eyes are enough to start. The sky changes through the year.', 'Find three constellations on the next clear night.', 0, 1),
  h('hob-instrument', 'learning', 'Playing an instrument', 'A ukulele or a second-hand keyboard is enough for real songs.', 'Learn three chords and one song that uses them.', 2, 3),
  h('hob-genealogy', 'learning', 'Researching your family tree', 'Every answer gives you two more people to look for.', 'Write down everything you know, then ask the oldest person in your family to correct it.', 0, 2),
  h('hob-coding', 'learning', 'Learning to code', 'Free courses are good enough to get you to a small working program.', 'Finish one free beginner lesson and change something in the example to see what breaks.', 0, 3),
  h('hob-sign-language', 'learning', 'Learning a sign language', 'Each country has its own, and you can practise without making a sound.', 'Learn the finger alphabet used in your country and spell your name.', 0, 2),
  h('hob-wikipedia-editing', 'learning', 'Editing Wikipedia', 'You know something the article on your town gets wrong.', 'Make an account and fix one typo or add one source.', 0, 1),
  h('hob-locksport', 'learning', 'Lock picking as a puzzle', 'A small mechanical puzzle you solve by feel. Only ever pick locks you own.', 'Check that picks are legal where you live, then get a clear practice lock.', 2, 1),

  h('hob-cycling', 'outdoors', 'Cycling', 'You see more than from a car and get further than on foot.', 'Rent a bike for a day before you buy one.', 2, 3),
  h('hob-birdwatching', 'outdoors', 'Birdwatching', 'It works in a park, on a balcony or from a bus stop.', 'List every bird you can identify in 20 minutes outside.', 0, 2),
  h('hob-hiking', 'outdoors', 'Hiking', 'Start with short marked trails in the shoes you have.', 'Walk one marked trail of about 5 km and tell someone your route.', 0, 4),
  h('hob-herb-garden', 'outdoors', 'Growing herbs', 'A sunny windowsill is enough space.', 'Plant basil or mint in one pot and water it when the top feels dry.', 1, 1),
  h('hob-nature-journal', 'outdoors', 'Nature journaling', 'Half sketchbook, half field notes. You don\'t need to draw well.', 'Sit in one spot for 15 minutes and record what you see, hear and smell.', 0, 1),
  h('hob-fossil-hunting', 'outdoors', 'Fossil hunting', 'Some beaches and quarries have them lying on the surface.', 'Find a site where collecting is allowed, or join a guided hunt.', 1, 3),
  h('hob-foraging', 'outdoors', 'Foraging', 'You start noticing food on walks you have done for years.', 'Go on a guided walk first. Never eat anything you can\'t identify for certain.', 1, 2),
  h('hob-kayaking', 'outdoors', 'Kayaking', 'You reach places with no path to them.', 'Book a beginner lesson that includes the life jacket and the boat.', 2, 3),
  h('hob-bonsai', 'outdoors', 'Growing bonsai', 'A tree you look after for decades, in a pot on a shelf.', 'Get a hardy starter tree and learn how much water that species needs.', 2, 1),

  h('hob-running-group', 'social', 'Running with a group', 'Many groups are free and have a slow pace for beginners.', 'Find a free local group and tell them it is your first time.', 0, 2),
  h('hob-pub-quiz', 'social', 'Quiz nights', 'The same table, the same people, a different subject you know nothing about.', 'Get three people together and enter the next quiz near you.', 1, 2),
  h('hob-partner-dance', 'social', 'Partner dancing', 'Salsa, swing or tango. Beginner classes usually rotate partners, so you can go alone.', 'Go to one beginner class and stay for the practice after it.', 2, 3),
  h('hob-book-club', 'social', 'Book club', 'You read things you would never have picked, and then you argue about them.', 'Ask your library whether it runs one, or invite three friends and pick a short book.', 0, 2),
  h('hob-tabletop-rpg', 'social', 'Tabletop role-playing games', 'You and your friends tell a story, and the dice ruin your plans.', 'Download a free starter ruleset and run one evening with friends.', 0, 3),
  h('hob-choir', 'social', 'Singing in a choir', 'Plenty of community choirs take people who can\'t read music.', 'Find a choir with no audition and go to one rehearsal.', 1, 2),
  h('hob-community-theatre', 'social', 'Community theatre', 'There is work on stage and behind it, so you don\'t have to act.', 'Ask a local group what help its next show needs.', 0, 4),
  h('hob-team-sport', 'social', 'Joining a casual team', 'Five-a-side, volleyball or softball, with people who mostly come for the chat.', 'Look for a league that takes single players and ask for a trial game.', 2, 2),

  h('hob-museums', 'urban', 'Visiting small museums', 'The odd ones are the best, and some have free days.', 'List five museums near you that you have never entered. Start with the smallest.', 1, 2),
  h('hob-city-walks', 'urban', 'Walking every street', 'Pick an area and walk all of it, marking off streets on a map.', 'Print or screenshot a map of your neighbourhood and do the first ten streets.', 0, 2),
  h('hob-film-photography', 'urban', 'Film photography', 'A roll has 24 or 36 shots, so you look harder before each one.', 'Get a second-hand camera and one roll, and shoot it all in one neighbourhood.', 2, 2),
  h('hob-urban-sketching', 'urban', 'Urban sketching', 'Groups meet in cafés and squares to draw the same view in very different ways.', 'Sit on a bench and draw one building in 20 minutes.', 0, 2),
  h('hob-thrifting', 'urban', 'Second-hand hunting', 'Most of it is junk, which is why the good find feels so good.', 'Pick one thing to look for, like glassware or denim, and visit three shops.', 1, 2),
  h('hob-vinyl', 'urban', 'Collecting records', 'Shops with cheap boxes let you take a chance on a cover you like.', 'Visit a record shop and listen before you spend money on a player.', 2, 2),
  h('hob-coffee-map', 'urban', 'Mapping your city\'s cafés', 'Your own guide is better than any list, because it has your taste in it.', 'Try one new café this week and note the coffee, the noise and the chairs.', 1, 2),
  h('hob-architecture', 'urban', 'Spotting architecture', 'Once you know a few styles, every street has something to look at.', 'Learn to recognise three building styles and find one of each near you.', 0, 1),

  h('hob-swimming', 'wellness', 'Swimming', 'Easy on the joints, and no phone in the water.', 'Look up your pool\'s lane times and pass price, and go twice before buying a pass.', 2, 2),
  h('hob-journaling', 'wellness', 'Journaling', 'A few lines a day, in any notebook you already have.', 'Write three sentences before bed for a week.', 0, 1),
  h('hob-meditation', 'wellness', 'Meditation', 'Ten minutes, a chair and nothing to buy.', 'Sit for five minutes at the same time each day this week.', 0, 1),
  h('hob-home-yoga', 'wellness', 'Yoga at home', 'Free videos cover the basics. A mat is the only thing worth buying.', 'Get a basic mat and follow one 20-minute beginner video.', 1, 2),
  h('hob-tai-chi', 'wellness', 'Tai chi', 'Slow movement you can learn in a park, at almost any age.', 'Look for a free group in a park, or follow one short beginner video.', 0, 2),
  h('hob-running', 'wellness', 'Running', 'Alternate running and walking at first. It counts.', 'Do 20 minutes: one minute easy running, two minutes walking, and repeat.', 0, 2),
  h('hob-bodyweight', 'wellness', 'Bodyweight training', 'Floor, wall and chair. That is the whole gym.', 'Do three rounds of squats, wall push-ups and a short plank.', 0, 2),
  h('hob-jigsaws', 'wellness', 'Jigsaw puzzles', 'Your hands are busy and your head goes quiet.', 'Get a second-hand 500-piece puzzle and leave it out on a table.', 1, 2),
  h('hob-dance-class', 'wellness', 'Solo dance classes', 'Ballet, hip-hop or contemporary, all with beginner levels for adults.', 'Book one drop-in class and stand where you can see the teacher\'s feet.', 2, 2),
];
