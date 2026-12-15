import { Panel } from './Panel';
import { h } from '@/utils/dom-utils';
import { safeStorageGet, safeStorageSet } from '@/utils/safe-storage';
import { askJoshua } from '@/services/ask-joshua';
import { ASK_JOSHUA_MAX_HISTORY, ASK_JOSHUA_MAX_QUESTION, type AskJoshuaResponse, type AskJoshuaTurn } from '../../shared/ask-joshua';
import '../styles/ask-joshua.css';

const VOICE_KEY = 'wm-ask-joshua-voice';
const EXAMPLES = [
  "What's the biggest story in the last day?",
  "What's happening in Sudan?",
  'How resilient is Japan, and what is in its news?',
];

function speechAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

/** Text as spoken: citations and URLs removed. */
function spokenText(text: string): string {
  return text.replace(/\[\d{1,2}(?:\s*[,–-]\s*\d{1,2})*\]/g, '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
}

function safeLink(link: string): string | null {
  try {
    const u = new URL(link);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

export class AskJoshuaPanel extends Panel {
  private readonly log: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  private readonly askBtn: HTMLButtonElement;
  private readonly voiceBtn: HTMLButtonElement;
  private readonly status: HTMLElement;
  private history: AskJoshuaTurn[] = [];
  private busy = false;
  private voiceOn = speechAvailable() && safeStorageGet(VOICE_KEY) === 'on';
  private abort: AbortController | null = null;

  constructor() {
    super({
      id: 'ask-joshua',
      title: 'Ask Joshua',
      defaultRowSpan: 2,
      infoTooltip: "Ask questions across the last 24 hours of this dashboard's headlines. Joshua answers with your own AI model, cites the headlines he used, and adds Resilience Lens scores for countries you name.",
    });

    this.log = h('div', { className: 'aj-log', 'aria-live': 'polite' });
    this.status = h('p', { className: 'aj-status' });
    this.input = h('textarea', {
      className: 'aj-input',
      rows: 2,
      maxLength: ASK_JOSHUA_MAX_QUESTION,
      placeholder: 'Ask Joshua about the news…',
      'aria-label': 'Question for Joshua',
    }) as HTMLTextAreaElement;
    this.askBtn = h('button', { className: 'aj-btn aj-primary', type: 'submit' }, 'Ask') as HTMLButtonElement;
    this.voiceBtn = h('button', { className: 'aj-btn', type: 'button', 'aria-pressed': String(this.voiceOn) }) as HTMLButtonElement;
    const clearBtn = h('button', { className: 'aj-btn', type: 'button' }, 'Clear');

    this.renderVoiceLabel();
    if (!speechAvailable()) {
      this.voiceBtn.disabled = true;
      this.voiceBtn.title = 'This browser has no speech voice';
    }
    this.voiceBtn.addEventListener('click', () => this.toggleVoice());
    clearBtn.addEventListener('click', () => this.clear());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void this.ask(this.input.value);
      }
    });
    const form = h('form', { className: 'aj-form' }, this.input, this.askBtn) as HTMLFormElement;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.ask(this.input.value);
    });

    this.setContentNodes(
      h('div', { className: 'aj-wrap' },
        h('div', { className: 'aj-controls' }, this.voiceBtn, clearBtn),
        this.log,
        this.status,
        form,
      ),
    );
    this.renderWelcome();
  }

  /** Nothing to load up front; the panel answers on demand. */
  public async fetchData(): Promise<void> {}

  /** Called by the floating dock (bottom right) after it opens this panel. */
  public focusInput(): void {
    if (!this.input.disabled) this.input.focus();
  }

  private renderVoiceLabel(): void {
    this.voiceBtn.textContent = this.voiceOn ? 'Voice on' : 'Voice off';
    this.voiceBtn.setAttribute('aria-pressed', String(this.voiceOn));
  }

  private toggleVoice(): void {
    this.voiceOn = !this.voiceOn;
    safeStorageSet(VOICE_KEY, this.voiceOn ? 'on' : 'off');
    if (!this.voiceOn && speechAvailable()) window.speechSynthesis.cancel();
    this.renderVoiceLabel();
    if (this.voiceOn) this.speak('Voice online.');
  }

  private speak(text: string): void {
    if (!this.voiceOn || !speechAvailable()) return;
    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(spokenText(text));
      // A flat, unhurried machine voice: low pitch, a little slow.
      u.pitch = 0.55;
      u.rate = 0.92;
      const voices = synth.getVoices().filter((v) => v.lang?.toLowerCase().startsWith('en'));
      const preferred = voices.find((v) => /david|daniel|alex|male|google uk english male/i.test(v.name)) ?? voices[0];
      if (preferred) u.voice = preferred;
      synth.speak(u);
    } catch { /* speech refused by the browser */ }
  }

  private renderWelcome(): void {
    const chips = EXAMPLES.map((q) => {
      const b = h('button', { className: 'aj-chip', type: 'button' }, q);
      b.addEventListener('click', () => void this.ask(q));
      return b;
    });
    this.log.replaceChildren(
      h('div', { className: 'aj-msg aj-joshua' },
        h('b', null, 'JOSHUA'),
        h('p', null, 'Greetings. I read the last 24 hours of this dashboard\'s headlines. Ask me what is happening, and I will cite what I used.'),
      ),
      h('div', { className: 'aj-chips' }, ...chips),
    );
  }

  private clear(): void {
    this.abort?.abort();
    this.history = [];
    if (speechAvailable()) window.speechSynthesis.cancel();
    this.status.textContent = '';
    this.renderWelcome();
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.askBtn.disabled = busy;
    this.input.disabled = busy;
    this.status.textContent = busy ? 'Joshua is reading the feeds… the first answer after a pause can take up to a minute.' : '';
  }

  private async ask(raw: string): Promise<void> {
    const question = raw.trim();
    if (this.busy || question.length < 2) return;
    if (!this.history.length) this.log.replaceChildren();
    this.input.value = '';
    this.log.append(h('div', { className: 'aj-msg aj-you' }, h('b', null, 'YOU'), h('p', null, question)));
    this.scrollLog();
    this.setBusy(true);
    this.abort = new AbortController();
    try {
      const res = await askJoshua(question, this.history.slice(-ASK_JOSHUA_MAX_HISTORY), this.abort.signal);
      if (!this.element?.isConnected) return;
      this.log.append(this.renderAnswer(res));
      if (res.answer) {
        this.history.push({ q: question, a: res.answer });
        this.speak(res.answer);
      }
    } catch (err) {
      if (this.isAbortError(err) || !this.element?.isConnected) return;
      this.log.append(h('p', { className: 'aj-error' }, err instanceof Error ? err.message : 'Joshua could not be reached.'));
    } finally {
      this.setBusy(false);
      this.scrollLog();
      this.input.focus();
    }
  }

  private renderAnswer(res: AskJoshuaResponse): HTMLElement {
    if (!res.answer) {
      return h('p', { className: 'aj-error' }, res.error || 'No answer this time.');
    }
    const sources = res.sources.flatMap((s) => {
      const href = safeLink(s.link);
      const label = `${s.title} — ${s.source}`;
      return [h('li', { value: s.n },
        href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label) : h('span', null, label))];
    });
    const meta = [
      res.headlinesShown == null ? 'headline history unavailable' : `${res.headlinesShown} headlines read`,
      res.countries.length ? `Resilience Lens: ${res.countries.map((c) => c.name).join(', ')}` : '',
      res.model ?? '',
    ].filter(Boolean).join(' · ');
    return h('div', { className: 'aj-msg aj-joshua' },
      h('b', null, 'JOSHUA'),
      h('p', null, res.answer),
      sources.length ? h('ol', { className: 'aj-sources' }, ...sources) : null,
      h('small', { className: 'aj-meta' }, meta),
    );
  }

  private scrollLog(): void {
    this.log.scrollTop = this.log.scrollHeight;
  }

  public override destroy(): void {
    this.abort?.abort();
    if (speechAvailable()) window.speechSynthesis.cancel();
    super.destroy();
  }
}
