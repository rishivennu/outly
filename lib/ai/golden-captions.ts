/**
 * R1546: the golden set. Real-shaped posts (what is said or written, made up for this list, no real people), each
 * with a caption a creator would post and the generic captions models wrote for posts like it. The guard has to turn
 * every generic one down and let every good one through, and the scorer has to rank good over generic. The test
 * (tests/round-1546-caption-quality.test.ts) and the admin caption quality page both run it, so a change to the
 * cliche list or the grounding check that lets generic copy back in shows up at once.
 */
export interface GoldenCase {
  id: string;
  /** What the creator said or wrote about the post. */
  source: string;
  good: string;
  generic: string[];
}

export const GOLDEN: readonly GoldenCase[] = [
  {
    id: "scheduler-demo",
    source: "I used to post the same reel to Instagram, YouTube and LinkedIn one by one every Sunday night. Now I upload it once, write one caption, and it goes out to all three at 7pm.",
    good: "Sunday nights used to be me pasting one reel into three apps.\nNow it's one upload, one caption, out at 7pm everywhere.\nSend this to the friend still doing it by hand.",
    generic: [
      "Ready to level up your content game? 🚀\nThis tool is a total game-changer for creators.\nSave this for later!",
      "Zero chaos, all content. Stop wasting time and unlock your full potential today.",
    ],
  },
  {
    id: "chai-recipe",
    source: "Masala chai the way my nani makes it: crush the ginger, boil the water with cardamom first, then tea leaves, then milk, and let it rise three times.",
    good: "Nani's rule: the chai has to rise three times before it's ready.\nGinger crushed, cardamom first, milk last.\nWhat's your family's chai rule?",
    generic: [
      "Elevate your mornings with this effortless chai recipe ✨ You won't believe how good it is!",
      "In today's fast-paced world, take a moment for yourself. Let's dive in to the perfect cup.",
    ],
  },
  {
    id: "gym-mistake",
    source: "Most people at my gym bend their back on the deadlift. Keep the bar touching your shins, push the floor away, and stand up tall at the top.",
    good: "If the bar leaves your shins, your back pays for it.\nPush the floor away and stand tall at the top.\nSave this for your next pull day.",
    generic: [
      "Supercharge your workouts with this one simple trick! Transform your body like a pro 💪",
      "Unleash your strength and skyrocket your gains. Don't miss out!",
    ],
  },
  {
    id: "hinglish-budget",
    source: "Maine is mahine salary aate hi 3 accounts mein paisa baant diya: rent, kharcha aur savings. Pehli baar month end mein paisa bacha.",
    good: "Salary aate hi 3 accounts: rent, kharcha, savings.\nPehli baar month end pe paisa bacha.\nTum kaise baant-te ho?",
    generic: [
      "Ready to transform your finances? This budgeting hack is a game changer!",
      "Unlock financial freedom with these seamless money tips. Stay tuned for more!",
    ],
  },
  {
    id: "invented-number",
    source: "I switched my phone to grayscale for a week. I picked it up way less, and I finished the book I had been stuck on.",
    good: "A week of grayscale and my phone got boring.\nI finally finished the book I'd been stuck on.\nWould you try it?",
    generic: ["I cut my screen time by 73% in 7 days with grayscale mode.\nHere's how you can too."],
  },
  {
    id: "travel-tip",
    source: "Hampi at sunrise from Matanga Hill. Start the climb at 5:15, carry a torch, and the boulders glow orange by six.",
    good: "Matanga Hill at 5:15, torch in hand.\nBy six the boulders of Hampi glow orange.\nTag the friend who'd wake up for this.",
    generic: ["Embark on a journey you'll never forget. Look no further for your next adventure! ✈️"],
  },
];
