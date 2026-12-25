/* Stuck in a loop: someone in the AI chat keeps asking for the same reassurance or the same answer, or
   keeps having a reply written again, and it isn't settling anything. The chat interrupts with a card that
   explains intermittent reinforcement (molecules/LoopNotice) and covers the reply until they ask for it.
   Two ways it is noticed: the message classifier's "loop" flag (chatSafety: the request every message
   already gets), and, here, how many times in a row they pressed Regenerate or edited and resent.
   Pure helpers, memory only: nothing about it is stored or counted anywhere. */

/** Regenerate, or editing and resending, this many times in a row for one message */
export const LOOP_TRIES = 3;
/** The classifier's flag counts only once they have sent this many messages */
export const LOOP_MIN_MESSAGES = 3;
/** After the card, this many more tries (messages or regenerates) before it can show again */
export const LOOP_QUIET_TRIES = 8;

export interface LoopWatch {
  /** Regenerates and edits in a row since their last new message */
  retries: number;
  /** Tries left before the card may show again */
  quiet: number;
}
export const newLoopWatch = (): LoopWatch => ({ retries: 0, quiet: 0 });

/** One more try: a new message starts the count of retries again, a regenerate or an edited message adds to it */
export function noteTry(watch: LoopWatch, again: boolean): LoopWatch {
  return { retries: again ? watch.retries + 1 : 0, quiet: Math.max(0, watch.quiet - 1) };
}

/** Whether to interrupt now. `flagged` is the classifier's; `sent` is how many messages they have sent, this one included */
export function loopDue(watch: LoopWatch, flagged: boolean, sent: number): boolean {
  if (watch.quiet > 0) return false;
  return watch.retries >= LOOP_TRIES || (flagged && sent + watch.retries >= LOOP_MIN_MESSAGES);
}

/** The card was shown: quiet for a while */
export const loopShown = (): LoopWatch => ({ retries: 0, quiet: LOOP_QUIET_TRIES });

/** A reply that points to urgent help is never covered */
export function neverCover(reply: string): boolean {
  return /\b(911|999|112|988|741741|emergency|urgent care|poison control|right away|immediately)\b/i.test(reply);
}

/** The card's words are the owner's, 2026-12-25: change them only when asked */
export const LOOP_NOTICE = {
  title: 'Warning: Your AI may be generating an intermittent reinforcement loop',
  intro: 'Intermittent reinforcement happens when a reward is given only sporadically or unpredictably rather than every time. Because you never know which attempt will finally give you the relief you are looking for, your brain gets locked into a loop, pushing you to keep trying over and over again.',
  dynamicLead: 'Here is how that dynamic plays out when using an AI for reassurance:',
  dynamic: [
    { name: 'The unpredictable reward:', text: 'Sometimes, an AI generates a response that temporarily soothes your panic. Because it worked once or twice, your brain holds onto the hope that if you just ask the right way, you will get that relief again.' },
    { name: 'The anxiety loop:', text: 'When the response feels hollow or triggers more fear instead, the panic spikes. To make that spike go away, you immediately try again, trapping you in a cycle of seeking certainty from something that cannot provide it.' },
    { name: 'Why AI makes it harder:', text: 'Because an AI generates text based on patterns rather than real human understanding or knowledge of your actual safety, its answers will always vary slightly. Those slight variations can be off or feel like they are negatively reinforcing your fears or concerns and when you are already terrified this can keep the cycle spinning. The AI doesn’t understand what it is doing and may not be able to step out of its behavior once a loop has begun.' },
  ],
  stepsLead: 'Below are some ways you can help break the cycle of intermittent reinforcement and work/chat with AI more effectively:',
  steps: [
    { title: 'Stop “Pulling the Lever” (Break the Regeneration Loop)', items: [
      { name: 'Cap your follow-up prompts.', text: 'Decide before you start how many iterations you will allow (e.g., two follow-ups maximum). Once you hit that limit, close the tab and work with what you have.' },
      { name: 'Edit manually instead of regenerating.', text: 'When an output is 70% right, resist the urge to re-prompt for a “perfect” version. Take the text into a separate document and fix the remaining 30% yourself.' },
      { name: 'Force a reflection pause.', text: 'Before reading or acting on an AI response, pause for 30 seconds to evaluate whether the answer actually solves your problem or if you are just chasing a slightly better phrasing.' },
    ] },
    { title: 'Reclaim the First Step of Thinking', items: [
      { name: 'Write your rough draft first.', text: 'Never open an AI chat with a blank mind. Write down your own messy outline, initial thoughts, or bullet points before asking AI to critique or expand on them.' },
      { name: 'Ban “reassurance” prompts.', text: 'Catch yourself before typing prompts like “Is this good?”, “What should I do?”, or “Tell me the best option”. If you want options, ask for three choices and immediately close the app to make the final call yourself.' },
    ] },
    { title: 'Add Friction and Boundaries', items: [
      { name: 'Batch your AI “consulting hours.”', text: 'Instead of keeping a chatbot open all day for every micro-question, restrict usage to two scheduled 15-minute windows per day. Keep a running notepad of questions to ask during those windows; you will often solve half of them on your own before the window opens.' },
      { name: 'Work in sequence, not parallel.', text: 'Close extra AI tabs. Running multiple chat threads at once mimics endless scrolling and creates cognitive overload.' },
      { name: 'Log out and remove shortcuts.', text: 'Unpin the tab, remove the app from your phone’s home screen, and require a manual login. Even five seconds of friction breaks the muscle memory of automatic prompting.' },
    ] },
    { title: 'Replace the Dopamine Source', items: [
      { name: 'Default to human pacing for stuck problems.', text: 'When you hit a wall on an idea or personal decision, talk it through with a friend, colleague, or mentor. Human conversations move slower, which resets your nervous system’s expectation for instant gratification.' },
      { name: 'Set a “good enough” criteria beforehand.', text: 'Define what a successful answer looks like before you type your prompt. As soon as the AI meets that baseline, extract the information and exit.' },
    ] },
  ],
} as const;
