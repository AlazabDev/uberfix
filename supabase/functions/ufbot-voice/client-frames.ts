/**
 * إطارات العميل تُعاد صياغتها قبل إرسالها لخدمة الصوت:
 * إعدادات الجلسة تقتصر على خصائص الصوت، والنص يُرسل بدور المستخدم فقط،
 * فلا يستطيع المتصل تغيير تعليمات المساعد أو أدواته.
 */
const TYPE_ONLY = new Set(['input_audio_buffer.clear', 'input_audio_buffer.commit', 'response.create', 'response.cancel']);
const SESSION_KEYS = [
  'modalities', 'input_audio_format', 'output_audio_format', 'voice', 'input_audio_transcription',
  'turn_detection', 'input_audio_noise_reduction', 'input_audio_echo_cancellation',
];
const MAX_TEXT = 3000;

export function sanitizeClientFrame(raw: string): string | null {
  let frame: any;
  try { frame = JSON.parse(raw); } catch { return null; }
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return null;
  const type = frame.type;
  if (TYPE_ONLY.has(type)) return JSON.stringify({ type });
  if (type === 'input_audio_buffer.append') {
    return typeof frame.audio === 'string' ? JSON.stringify({ type, audio: frame.audio }) : null;
  }
  if (type === 'session.update') {
    const source = frame.session && typeof frame.session === 'object' && !Array.isArray(frame.session) ? frame.session : {};
    const session: Record<string, unknown> = {};
    for (const key of SESSION_KEYS) if (key in source) session[key] = source[key];
    return JSON.stringify({ type, session });
  }
  if (type === 'conversation.item.create') {
    const item = frame.item;
    if (!item || item.type !== 'message' || item.role !== 'user' || !Array.isArray(item.content)) return null;
    const content = item.content
      .filter((part: any) => part && part.type === 'input_text' && typeof part.text === 'string' && part.text.trim())
      .slice(0, 4)
      .map((part: any) => ({ type: 'input_text', text: part.text.slice(0, MAX_TEXT) }));
    if (!content.length) return null;
    return JSON.stringify({ type, item: { type: 'message', role: 'user', content } });
  }
  return null;
}
