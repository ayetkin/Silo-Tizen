import type { MediaRequest, RequestTitle } from "../contracts/v2/requests.ts";
import { artworkUrl } from "./browseModel.ts";
import { heroBackdrop, type Tints } from "./heroBackdrop.ts";
import { requestProgress, requestReasonCopy, type RequestProgress } from "./requestProgress.ts";
import { el } from "./screen.ts";
import { TMDB_LOGO_PATH } from "./acknowledgements.ts";
import { balanceTwoLineText } from "./textLayout.ts";
import { shownLocale } from "../i18n/format.ts";
import { integerText } from "../i18n/numbers.ts";
import { translate } from "../i18n/translate.ts";
import { runtimeText } from "./cardPresentation.ts";

const palette = new Map<string, Tints>();
export function requestTrack(progress: RequestProgress, labels = false): HTMLElement {
    const track = el("div", "requests-track");
    track.dataset.requestDisplay = progress.display;
    track.setAttribute("aria-label", progress.long);
    for (const [index, label] of [translate("requests.stage.requested"), translate("requests.stage.approved"), translate("requests.stage.downloading"), translate("requests.stage.library")].entries()) {
        const step = el("span", "requests-step", labels ? label : "");
        step.dataset.state = index < progress.completed ? "complete" : index === progress.current ? "current" : "future";
        track.appendChild(step);
    }
    return track;
}
/** Apple's `marqueeContent` meta parts, which `TVFocusMarquee.metaText` joins with " · " into one `Text`. */
function requestMetadataParts(title: RequestTitle | MediaRequest): string[] {
    const requested = "createdAt" in title && title.createdAt !== undefined ? translate("requests.requestedOn", { date: requestDate(title.createdAt) }) : undefined;
    return [title.year !== undefined && title.year > 0 ? integerText(title.year) : undefined, title.mediaType === "series" ? "Series" : "Movie", requested].filter((value): value is string => value !== undefined && value !== "");
}
export function requestMetadata(title: RequestTitle | MediaRequest): string { return requestMetadataParts(title).join(" · "); }

/** Apple's `.dateTime.month(.abbreviated).day().locale(AppLanguage.formattingLocale)`. */
export function requestDate(instant: number): string { return new Intl.DateTimeFormat(shownLocale(), { month: "short", day: "numeric" }).format(new Date(instant)); }

const TARGET_PHASES = new Map<string, (quality: string) => string>([
    ["completed", quality => translate("requests.target.done", { quality })],
    ["downloading", quality => translate("requests.target.downloading", { quality })],
    ["queued", quality => translate("requests.target.queued", { quality })],
    ["approved", quality => translate("requests.target.queued", { quality })],
    ["pending", quality => translate("requests.target.pending", { quality })],
    ["failed", quality => translate("requests.target.failed", { quality })],
]);

/** Apple RequestTargetSummary.text: per-quality breakdown only when a request targets multiple qualities. */
export function requestTargetSummary(targets: MediaRequest["targets"]): string | undefined {
    if ((targets?.length ?? 0) <= 1) return undefined;
    const parts = targets?.flatMap(target => {
        const phase = TARGET_PHASES.get(target.status);
        return target.quality && phase !== undefined ? [phase(target.quality)] : [];
    });
    return parts && parts.length > 0 ? parts.join(" · ") : undefined;
}

/** Apple RequestRowCopy.status: appends failure reason or multi-target summary after the long label. */
export function requestRowStatus(record: MediaRequest, progress: RequestProgress): string {
    if (progress.display === "needsAttention") {
        const reason = requestReasonCopy(record.lastError);
        return reason !== undefined ? `${progress.long} · ${reason}` : progress.long;
    }
    if (progress.display === "onTheWay") {
        const targets = requestTargetSummary(record.targets);
        return targets !== undefined ? `${progress.long} · ${targets}` : progress.long;
    }
    return progress.long;
}

export function requestQuality(targets: MediaRequest["targets"]): string | undefined {
    return requestTargetSummary(targets) ?? (targets?.map(target => target.quality).filter(Boolean).join(" · ") || undefined);
}

export function requestStatusLabel(progress: RequestProgress, text = progress.short): HTMLElement {
    const label = el("span", "requests-status-label", text);
    label.dataset.requestDisplay = progress.display;
    return label;
}

function strokeIcon(d: string): SVGSVGElement {
    return strokePaths([d]);
}

function strokePaths(paths: readonly string[], className?: string): SVGSVGElement {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("viewBox", "0 0 24 24");
    if (className !== undefined) { svg.classList.add(className); svg.setAttribute("aria-hidden", "true"); }
    for (const d of paths) { const path = document.createElementNS("http://www.w3.org/2000/svg", "path"); path.setAttribute("d", d); svg.appendChild(path); }
    return svg;
}

export function requestPosterBadge(progress: RequestProgress): HTMLElement | undefined {
    if (progress.display === "unavailable") return undefined;
    const badge = el("span", "requests-status-badge"); badge.dataset.requestDisplay = progress.display; badge.setAttribute("aria-hidden", "true");
    badge.appendChild(strokeIcon(progress.display === "inLibrary" ? "M5 12l4 4L19 6" : progress.display === "onTheWay" ? "M12 4v16m-6-6 6 6 6-6" : progress.display === "pending" ? "M12 7v5l3 2M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16" : "M12 4v10m0 4v2"));
    return badge;
}

export function requestPlusIcon(): SVGSVGElement {
    return strokePaths(["M12 1.5v21M1.5 12h21"], "requests-action-icon");
}

export function requestBellIcon(): SVGSVGElement {
    return strokePaths(["M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9", "M13.73 21a2 2 0 0 1-3.46 0"], "requests-secondary-icon");
}

export function requestBellSlashIcon(): SVGSVGElement {
    return strokePaths(["M13.73 21a2 2 0 0 1-3.46 0", "M18.63 13A17.89 17.89 0 0 1 18 8", "M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14", "M18 8a6 6 0 0 0-9.33-5", "M2 2l20 20"], "requests-secondary-icon");
}

export function requestXmarkIcon(): SVGSVGElement {
    return strokePaths(["M6 6 18 18M18 6 6 18"], "requests-secondary-icon");
}

/** Apple's rail is a lazy stack in a 100...1820 scroll view with clipping disabled: a card that touches those bounds draws whole, and one past them does not draw. */
export function cullToRailBounds(rail: HTMLElement): void {
    const observer = new IntersectionObserver(entries => { for (const entry of entries) entry.target.classList.toggle("requests-card-culled", !entry.isIntersecting); }, { root: rail, rootMargin: "0px -100px" });
    for (const card of rail.querySelectorAll(".requests-card")) observer.observe(card);
}

function detailTitle(title: string): HTMLElement {
    const heading = el("h1", "requests-detail-title"); heading.setAttribute("aria-label", title);
    for (const separator of [": ", " — ", " – ", " - "]) {
        const at = title.indexOf(separator), primary = title.slice(0, at).trim(), secondary = title.slice(at + separator.length).trim();
        if (at >= 0 && primary && secondary) { heading.append(el("span", "requests-title-primary", primary), el("span", "requests-title-secondary", secondary)); return heading; }
    }
    heading.appendChild(el("span", "requests-title-primary", title)); return heading;
}

function detailMetadata(title: RequestTitle | MediaRequest): HTMLElement {
    const row = el("div", "requests-metadata requests-detail-metadata");
    if ("contentRating" in title && title.contentRating) row.appendChild(el("span", "requests-rating-chip", title.contentRating));
    if (title.year) row.appendChild(el("span", "", integerText(title.year)));
    if (title.mediaType === "series") {
        if ("numberOfSeasons" in title && title.numberOfSeasons !== undefined && title.numberOfSeasons > 0) row.appendChild(el("span", "", translate("requests.detail.seasons", { count: title.numberOfSeasons })));
    } else if ("runtime" in title) { const runtime = runtimeText(title.runtime); if (runtime !== undefined) row.appendChild(el("span", "", runtime)); }
    const rating = requestRating(title); if (rating !== undefined) row.appendChild(rating);
    if ("genres" in title) for (const genre of title.genres?.slice(0, 3) ?? []) row.appendChild(el("span", "", genre));
    return row;
}

function requestRating(title: RequestTitle | MediaRequest): HTMLElement | undefined {
    if (!("voteAverage" in title) || title.voteAverage === undefined || title.voteAverage <= 0) return undefined;
    const rating = el("span", "requests-tmdb"), logo = el("img", ""); logo.src = TMDB_LOGO_PATH; logo.alt = "TMDB";
    rating.append(logo, el("span", "", title.voteAverage.toFixed(1))); return rating;
}

function detailProgress(title: RequestTitle | MediaRequest, progress: RequestProgress): HTMLElement {
    const block = el("div", "requests-detail-progress"); const fields = el("div", "requests-summary");
    const field = (label: string, value: string | HTMLElement): void => { const column = el("div", "requests-summary-field"); column.append(el("div", "requests-summary-label", label), typeof value === "string" ? el("div", "requests-summary-value", value) : value); fields.appendChild(column); };
    field(translate("requests.strip.status"), requestStatusLabel(progress, progress.long));
    if ("createdAt" in title && title.createdAt !== undefined) field(translate("requests.strip.requested"), requestDate(title.createdAt));
    if ("targets" in title) { const quality = requestQuality(title.targets); if (quality !== undefined) field(translate("requests.strip.quality"), quality); }
    const track = requestTrack(progress, true); track.classList.add("requests-track-labels");
    block.append(fields, track); return block;
}

export function requestHero(title: RequestTitle | MediaRequest, baseUrl: string, metadata?: RequestTitle, detail = false): HTMLElement {
    const root = el("div", detail ? "requests-hero requests-detail-hero" : "requests-hero");
    const path = metadata?.backdropPath ?? title.backdropPath;
    const reference = path?.startsWith("/") && !path.startsWith("//") ? `https://image.tmdb.org/t/p/w1280${path}` : path;
    const url = artworkUrl(reference, baseUrl);
    // Tizen divergence (docs/parity-decisions.md): the Requests hub preview follows focus, so only the detail page draws a backdrop.
    if (detail && url !== undefined) root.appendChild(heroBackdrop(url, undefined, palette));
    const copy = el("div", "requests-hero-copy");
    // Apple's detail progress and discover hub preview exclude unavailable: the action or card says so, and nothing was requested (RequestDetailViewModel.progress, TVRequestsPage.marqueeContent).
    const titleProgress = requestProgress(title), progress = titleProgress?.display === "unavailable" && (detail || "request" in title) ? undefined : titleProgress;
    if (detail) {
        if (progress?.display !== "inLibrary") copy.appendChild(el("div", "requests-eyebrow", translate(progress === undefined ? "requests.detail.eyebrowNotInLibrary" : "requests.detail.eyebrowRequested")));
        copy.append(detailTitle(title.title), detailMetadata(metadata ?? title));
    } else {
        const metadata = el("p", "requests-metadata"); metadata.appendChild(el("span", "requests-meta", requestMetadata(title)));
        const rating = requestRating(title); if (rating !== undefined) metadata.appendChild(rating);
        copy.append(el("h1", "requests-hero-title", title.title), metadata);
    }
    copy.appendChild(el("p", "requests-synopsis", metadata?.overview ?? title.overview ?? ""));
    if (progress !== undefined) {
        if (detail && progress.display !== "inLibrary") copy.appendChild(detailProgress(title, progress));
        else if (!detail) {
            const status = el("div", "requests-progress");
            const statusText = "id" in title ? requestRowStatus(title, progress) : progress.long;
            status.append(requestStatusLabel(progress, statusText), requestTrack(progress));
            copy.appendChild(status);
        }
    }
    if (detail) {
        const credit = metadata?.director ? translate("detail.directedBy", { names: metadata.director }) : metadata?.creators?.length ? translate("requests.createdBy", { names: metadata.creators.slice(0, 2).join(", ") }) : undefined;
        if (credit !== undefined) copy.appendChild(el("p", "requests-credit", credit));
    }
    if (detail) root.dataset.hasStatus = String(progress !== undefined && progress.display !== "inLibrary");
    root.appendChild(copy);
    if (!detail) requestAnimationFrame(() => {
        const heading = root.querySelector<HTMLElement>(".requests-hero-title"), synopsis = root.querySelector<HTMLElement>(".requests-synopsis");
        if (!root.isConnected || heading === null || synopsis === null) return;
        balanceTwoLineText(heading);
        synopsis.style.webkitLineClamp = heading.getBoundingClientRect().height > parseFloat(getComputedStyle(heading).lineHeight) * 1.5 ? "2" : "3";
    });
    return root;
}

/** Apple's `tray` symbol at its 51 x 37 size. */
export const TRAY_ICON = '<svg viewBox="0 0 51 37" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"><path d="M1.5 16 9.6 4.2a6 6 0 0 1 4.9-2.7h22a6 6 0 0 1 4.9 2.7L49.5 16v13.5a6 6 0 0 1-6 6h-36a6 6 0 0 1-6-6Z"/><path d="M1.5 16.5h14c1.3 0 2 .7 2.4 2a7.8 7.8 0 0 0 15.2 0c.4-1.3 1.1-2 2.4-2h14"/></svg>';
// The tvOS ProgressView: eight spokes stepping round, brightest ahead.
export const SPINNER_ICON = `<svg viewBox="0 0 40 40" stroke="currentColor" stroke-width="4.5" stroke-linecap="round">${[1, .35, .35, .35, .4, .5, .65, .8].map((opacity, spoke) => `<path d="M20 3v8" opacity="${opacity}" transform="rotate(${spoke * 45} 20 20)"/>`).join("")}</svg>`;

export function skeleton(width: number, height: number, opacity: number, radius = height / 2): HTMLElement {
    const node = el("div", "requests-loading-bar");
    node.style.width = `${width}px`; node.style.height = `${height}px`; node.style.borderRadius = `${radius}px`; node.style.background = `rgba(255,255,255,${opacity})`;
    return node;
}
export function group(className: string, ...children: HTMLElement[]): HTMLElement {
    const node = el("div", className);
    node.append(...children);
    return node;
}
/** Apple TVRequestsLoadingView with RequestRailSkeleton: static fills, replaced in place by the real page. */
/** Apple's small ProgressView on a primary action that is submitting. */
export function requestActionSpinner(): HTMLElement {
    const spinner = el("span", "requests-action-spinner");
    spinner.setAttribute("aria-hidden", "true");
    spinner.innerHTML = SPINNER_ICON;
    return spinner;
}

export function requestsLoadingPage(): HTMLElement {
    const block = skeleton(520, 72, .14, 12);
    block.classList.add("requests-loading-block");
    const spinner = el("span", "requests-loading-spinner");
    spinner.setAttribute("aria-hidden", "true");
    spinner.innerHTML = SPINNER_ICON;
    const marquee = group("requests-loading-marquee", block,
        group("requests-loading-meta", skeleton(118, 22, .12), skeleton(82, 22, .12), skeleton(150, 22, .12)),
        group("requests-loading-copy", skeleton(720, 18, .12), skeleton(610, 18, .12)),
        group("requests-loading-status", spinner, el("span", "requests-loading-label", translate("requests.loading"))));
    const cards = Array.from({ length: 8 }, (_, index) => group("requests-loading-card", skeleton(176, 264, .09 + index % 3 * .01, 12), skeleton(176 * .76, 18, .14), skeleton(176 * .38, 18 * .8, .09)));
    return group("requests-loading", marquee, group("requests-loading-rail", skeleton(300, 28, .14), group("requests-loading-cards", ...cards)));
}
