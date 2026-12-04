import { NATURAL_AMERICAN_TASK, type Engine, type GlossaryEntry } from '@/engine/types';
import { appendDelta, commitPiece } from '@/engine/text/commit';
import { MAX_TYPED_CHARS, normalizeTypedInput } from '@/shared/typed-translation';

/**
 * Rewrites Korean the reader typed into American English on the same engine as the
 * natural-English screen. Page translation does not call this, so its prompt stays the
 * ordinary one.
 */
export async function collectNaturalRewrite(
  engine: Engine,
  text: string,
  signal: AbortSignal,
  glossary?: readonly GlossaryEntry[],
  publish?: (piece: string) => void,
): Promise<string> {
  const trimmed = normalizeTypedInput(text);
  if (trimmed.length === 0 || trimmed.length > MAX_TYPED_CHARS || signal.aborted) return '';

  let streamed = '';
  let result = '';
  const emit = (): void => {
    const next = result.trim();
    if (next.length > 0) publish?.(next);
  };
  const terms = glossary?.filter((entry) => entry.source.length > 0 && entry.target.length > 0);
  for await (const chunk of engine.translate([{ id: 'natural-field', text: trimmed }], {
    src: 'ko',
    tgt: 'en',
    form: 'polite',
    task: NATURAL_AMERICAN_TASK,
    priority: 0,
    signal,
    ...(terms && terms.length > 0 ? { glossary: terms } : {}),
  })) {
    if (signal.aborted) return '';
    if (chunk.textDelta !== undefined) {
      // A decoder that resends the whole string so far must replace the buffer.
      // Concatenating that snapshot writes the sentence twice.
      streamed = chunk.restart === true ? chunk.textDelta : appendDelta(streamed, chunk.textDelta);
      result = streamed;
      emit();
    } else if (chunk.final !== undefined) {
      result = commitPiece(trimmed, streamed, chunk.final);
      streamed = result;
      emit();
    }
  }
  return result.trim();
}
