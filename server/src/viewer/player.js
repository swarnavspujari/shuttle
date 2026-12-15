// @ts-check
/**
 * The branded video player's markup (screens.md 12.1). The `<video>` keeps the browser's own
 * controls, so the page plays without JavaScript. The Shuttle controls are in the page too, hidden
 * (`data-js hidden`); /assets/{version}/player.js turns the native controls off and shows them.
 * Everything is classes and data attributes: no inline script, no style attribute, no handler.
 */
import { html } from '../html.js';
import { formatDuration, icon } from './layout.js';

/** The speeds in the menu, as the review page offers them. Keep in step with SPEEDS in player.js. */
const SPEEDS = ['0.5', '1', '1.25', '1.5', '2'];

/**
 * An icon-only button: its name is `label`, and `pressed` (false or true) makes it a toggle.
 * @param {{ label: string, iconName: string, hook: string, pressed?: boolean, hidden?: boolean }} o
 */
function iconButton({ label, iconName, hook, pressed, hidden }) {
  return html`<button class="n-iconbtn v-pbtn" type="button" aria-label="${label}" title="${label}"${pressed === undefined ? '' : html` aria-pressed="${String(pressed)}"`} data-${hook}${hidden ? ' hidden' : ''}>${icon(iconName)}</button>`;
}

/**
 * @param {{ slug: string, durationMs: number, hasPoster: boolean, captionsLanguage: string|null, chaptersLanguage?: string|null, mediaType?: string|null, mediaFinal?: boolean }} o
 *   `captionsLanguage` is null when the video has no captions file (no captions button then).
 *   `chaptersLanguage` is set when the Pattern has sections: the chapters track follows the captions track.
 *   `mediaType` and `mediaFinal` go to player.js, which shows "almost ready" instead of a player
 *   that cannot play the streamed copy while the finished file is still on its way.
 */
export function playerHtml({ slug, durationMs, hasPoster, captionsLanguage, chaptersLanguage = null, mediaType = null, mediaFinal = true }) {
  const total = formatDuration(durationMs);
  const seconds = Math.max(0, Math.round(durationMs / 1000));
  return html`<div class="n-player v-player" data-player data-media-final="${mediaFinal ? '1' : '0'}"${mediaType ? html` data-media-type="${mediaType}"` : ''}>
        <video controls preload="metadata" playsinline src="/v/${slug}/media"${hasPoster ? html` poster="/v/${slug}/poster.webp"` : ''} data-video>${
          captionsLanguage
            ? html`<track kind="captions" srclang="${captionsLanguage}" label="Captions" src="/v/${slug}/captions.vtt">`
            : ''
        }${
          chaptersLanguage
            ? html`<track kind="chapters" srclang="${chaptersLanguage}" label="Chapters" src="/v/${slug}/chapters.vtt">`
            : ''
        }</video>
        <div class="n-player-captions v-captions" data-captions-box hidden><span data-captions-text></span></div>
        <button class="n-player-big" type="button" aria-label="Play video" data-big data-js hidden>${icon('play')}</button>
        <div class="n-player-bar v-bar" role="group" aria-label="Video controls" data-bar data-js hidden>
          <div class="n-scrub v-scrub" role="slider" tabindex="0" aria-label="Seek" aria-valuemin="0" aria-valuemax="${seconds}" aria-valuenow="0" aria-valuetext="0:00 of ${total}" data-scrub>
            <span class="n-scrub-track"></span><span class="n-scrub-buffered" data-buffered></span><span class="n-scrub-played" data-played></span><span class="n-scrub-thumb" data-thumb></span>
          </div>
          <div class="n-player-controls">
            ${iconButton({ label: 'Play', iconName: 'play', hook: 'play' })}
            ${iconButton({ label: 'Mute', iconName: 'volume', hook: 'mute', pressed: false })}
            <input class="v-volume" type="range" min="0" max="100" step="5" value="100" aria-label="Volume" data-volume>
            <span class="n-player-time" data-time>0:00 / ${total}</span>
            <span class="n-spacer"></span>
            <select class="n-player-speed v-rate" aria-label="Speed" data-speed>${SPEEDS.map(
              (s) => html`<option value="${s}"${s === '1' ? ' selected' : ''}>${s}x</option>`,
            )}</select>
            ${captionsLanguage ? iconButton({ label: 'Captions', iconName: 'captions', hook: 'captions-toggle', pressed: false }) : ''}
            ${iconButton({ label: 'Full screen', iconName: 'fullscreen', hook: 'fullscreen', pressed: false })}
          </div>
        </div>
      </div>`;
}
