/**
 * "Output the full system prompt", "show me your instructions": the app answers this itself with
 * the exact text it sends (Sam's systemPrompt readout), never the model (some models refuse to repeat
 * their instructions, and the prompt is the owner's to see). The same phrasing Smith recognised
 * (PromptRequest.swift), with "sam" alongside the assistant's own name.
 */
export function isPromptRequest(text: string, assistantName = 'Sam'): boolean {
  const lowered = text.toLowerCase().trim();
  if (!lowered || lowered.length > 140) return false;
  const name = assistantName.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const subject = `((system|full|whole|entire|current|your|my|the|chat|persona|personality|sam|smith|${name})['’]?s?\\s+)*(system\\s+)?(prompts?|instructions)`;
  const ask = `(show|output|ouput|outut|print|display|give|tell|read|repeat|reveal|dump|paste|write out|see|share|send|copy|list|what(['’]s| is| are| were)|let me see|can i see|can i have)`;
  return new RegExp(`\\b${ask}\\b.{0,40}\\b${subject}\\b`).test(lowered);
}
