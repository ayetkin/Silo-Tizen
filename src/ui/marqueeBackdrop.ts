// The Apple TV app's first-run backdrop (MarqueeBackdrop.swift): the mark's three colours as slow pools
// of light over black, mirrored on tvOS, a server's clamped accent tint, and fine grain. One instance
// sits behind every sign-in screen and survives screen changes.
//
// Ported exactly: the palettes' source colours and dim amounts, mesh points, stage values, the tint's
// alpha, centre and radius, and the grain's generator. Tizen draws the light still (see MarqueeBackdrop). Approximated: SwiftUI's MeshGradient interpolation is private, so the mesh is
// inverted bilinearly and its colours interpolated with Catmull-Rom cubics in device RGB; and
// `Color.mix`'s `.perceptual` space is not named by Apple, so it is taken as OKLab.

/** MarqueeScene.focus. Sign-in is account; Who's watching is profiles. */
export type MarqueeFocus = "account" | "profiles";

/**
 * MarqueeScene.shared. One stage for the whole first-run flow.
 * Sign-in and Who's watching write it. Change Account only reads it.
 */
class MarqueeScene {
    private serverConfirmed = false;
    focus: MarqueeFocus = "account";

    /** 0 choosing a server, 1 signing in, 2 choosing a profile. */
    get stage(): number {
        if (!this.serverConfirmed) return 0;
        switch (this.focus) {
            case "account": return 1;
            case "profiles": return 2;
            default: {
                const unreachable: never = this.focus;
                return unreachable;
            }
        }
    }

    /** A server answered (SignInServerModel.load / showActiveServer). */
    showServer(): void {
        this.serverConfirmed = true;
    }

    /** Back to the pre-connect state (TVServerSetupView.showGeneric). */
    showGeneric(): void {
        this.serverConfirmed = false;
        this.focus = "account";
    }
}

export const marqueeScene = new MarqueeScene();

export const GRAIN_SIDE = 96;
/** The drawn buffer, upscaled by the compositor; the light has no detail finer than this. */
const BUFFER_WIDTH = 64;
const BUFFER_HEIGHT = 36;

export type Rgb = readonly [number, number, number];
export type Point = readonly [number, number];

const BLUE = "#0034FB";
const RED = "#F50B4F";
const ORANGE = "#FD7403";
const BLACK = "#000000";

/** BrandLightLayer.palettes: row-major 3x3 per stage (server, sign-in, profiles), [colour, dim]. */
const PALETTES: readonly (readonly (readonly [string, number])[])[] = [
    [[BLUE, 0.46], [BLUE, 0.7], [RED, 0.8], [BLUE, 0.8], [BLUE, 0.86], [RED, 0.92], [BLACK, 0], [BLACK, 0], [BLACK, 0]],
    [[BLUE, 0.5], [RED, 0.58], [ORANGE, 0.58], [BLUE, 0.76], [RED, 0.74], [ORANGE, 0.82], [BLACK, 0], [BLACK, 0], [BLACK, 0]],
    [[RED, 0.56], [ORANGE, 0.52], [BLUE, 0.56], [ORANGE, 0.7], [RED, 0.66], [BLUE, 0.72], [BLUE, 0.9], [RED, 0.9], [ORANGE, 0.92]],
];
const MIDDLE = [0.42, 0.5, 0.6];
const CENTER_X = [0.3, 0.55, 0.5];

type Lab = readonly [number, number, number];

function hexRgb(hex: string): Rgb {
    const value = Number.parseInt(hex.replace("#", ""), 16);
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function toLinear(channel: number): number {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function toGamma(channel: number): number {
    const c = Math.min(1, Math.max(0, channel));
    return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
}

function toLab([r, g, b]: Rgb): Lab {
    const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function fromLab([L, A, B]: Lab): Rgb {
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    return [
        toGamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        toGamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        toGamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    ];
}

/** Color.mix(with: .black, by: amount): black is the origin of OKLab, so the mix scales it. */
const LAB_PALETTES: readonly (readonly Lab[])[] = PALETTES.map((palette) =>
    palette.map(([hex, dim]) => toLab(hexRgb(hex)).map((v) => v * (1 - dim)) as unknown as Lab),
);

/** BrandLightLayer's `staged`: values per stage, interpolated at a fractional stage. */
function staged<T>(values: readonly T[], stage: number, mix: (a: T, b: T, t: number) => T): T {
    const s = Math.min(Math.max(stage, 0), values.length - 1);
    const i = Math.min(Math.floor(s), values.length - 2);
    return mix(values[i] as T, values[i + 1] as T, s - i);
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** The nine mesh colours at `stage`, in device RGB 0-255. */
export function meshColors(stage: number): Rgb[] {
    return Array.from({ length: 9 }, (_, index) =>
        fromLab(staged(LAB_PALETTES.map((palette) => palette[index] as Lab), stage, (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)])),
    );
}

/** The nine mesh points at `stage` and timeline `phase` (seconds since the reference date). */
export function meshPoints(stage: number, phase: number): Point[] {
    // Two incommensurate periods so the drift never visibly loops.
    const a = Math.sin(phase / 13);
    const b = Math.cos(phase / 19);
    const middle = staged(MIDDLE, stage, lerp);
    const centerX = staged(CENTER_X, stage, lerp);
    return [
        [0, 0], [0.5 + 0.12 * a, 0], [1, 0],
        [0, middle + 0.06 * b], [centerX + 0.1 * b, middle - 0.08 * a], [1, middle - 0.06 * a],
        [0, 1], [0.5 - 0.1 * b, 1], [1, 1],
    ];
}

const cross = (ax: number, ay: number, bx: number, by: number): number => ax * by - ay * bx;

/** (u, v) of `p` in the quad a-b-c-d (u along a-b, v along a-d), or undefined outside it. */
function inverseBilinear(px: number, py: number, a: Point, b: Point, c: Point, d: Point): [number, number] | undefined {
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const fx = d[0] - a[0], fy = d[1] - a[1];
    const gx = a[0] - b[0] + c[0] - d[0], gy = a[1] - b[1] + c[1] - d[1];
    const hx = px - a[0], hy = py - a[1];
    const k2 = cross(gx, gy, fx, fy);
    const k1 = cross(ex, ey, fx, fy) + cross(hx, hy, gx, gy);
    const k0 = cross(hx, hy, ex, ey);
    const solveU = (v: number): number => {
        const dx = ex + gx * v, dy = ey + gy * v;
        return Math.abs(dx) >= Math.abs(dy) ? (hx - fx * v) / dx : (hy - fy * v) / dy;
    };
    const inside = (u: number, v: number): boolean => u >= -1e-6 && u <= 1 + 1e-6 && v >= -1e-6 && v <= 1 + 1e-6;
    if (Math.abs(k2) < 1e-9) {
        const v = -k0 / k1;
        const u = solveU(v);
        return inside(u, v) ? [u, v] : undefined;
    }
    const root = k1 * k1 - 4 * k0 * k2;
    if (root < 0) {
        return undefined;
    }
    const w = Math.sqrt(root);
    for (const v of [(-k1 - w) / (2 * k2), (-k1 + w) / (2 * k2)]) {
        const u = solveU(v);
        if (inside(u, v)) {
            return [u, v];
        }
    }
    return undefined;
}

/** Catmull-Rom through three nodes with clamped ends, at s in [0, 2]. */
function cubic(p0: number, p1: number, p2: number, s: number): number {
    const nodes = [p0, p0, p1, p2, p2];
    const i = Math.min(Math.floor(s), 1);
    const w = s - i;
    const [q0, q1, q2, q3] = [nodes[i] ?? 0, nodes[i + 1] ?? 0, nodes[i + 2] ?? 0, nodes[i + 3] ?? 0];
    return 0.5 * (2 * q1 + (q2 - q0) * w + (2 * q0 - 5 * q1 + 4 * q2 - q3) * w * w + (3 * q1 - q0 - 3 * q2 + q3) * w * w * w);
}

/** The light at screen point (x, y), both 0-1. tvOS mirrors the layer, so x reads from the right. */
export function sampleMesh(x: number, y: number, points: readonly Point[], colors: readonly Rgb[]): [number, number, number] {
    const mx = 1 - x;
    let s = 0;
    let t = 0;
    search: for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 2; col++) {
            const at = (r: number, c: number): Point => points[r * 3 + c] ?? [0, 0];
            const uv = inverseBilinear(mx, y, at(row, col), at(row, col + 1), at(row + 1, col + 1), at(row + 1, col));
            if (uv !== undefined) {
                s = col + Math.min(1, Math.max(0, uv[0]));
                t = row + Math.min(1, Math.max(0, uv[1]));
                break search;
            }
        }
    }
    const out: [number, number, number] = [0, 0, 0];
    for (let channel = 0; channel < 3; channel++) {
        const rows = [0, 1, 2].map((row) => {
            const c = (col: number): number => colors[row * 3 + col]?.[channel] ?? 0;
            return cubic(c(0), c(1), c(2), s);
        });
        out[channel] = Math.min(255, Math.max(0, cubic(rows[0] ?? 0, rows[1] ?? 0, rows[2] ?? 0, t)));
    }
    return out;
}

/**
 * MarqueeScene.clampedAccent: `#?RRGGBB` only, kept dark and calm enough for text over it:
 * saturation at most 0.7, brightness between 0.45 and 0.8 (HSB).
 */
export function clampedAccent(hex: string): Rgb | undefined {
    const trimmed = hex.trim();
    if (!/^#?[0-9A-Fa-f]{6}$/.test(trimmed)) {
        return undefined;
    }
    const [r, g, b] = hexRgb(trimmed.replace("#", "")).map((c) => c / 255) as unknown as [number, number, number];
    const max = Math.max(r, g, b);
    const delta = max - Math.min(r, g, b);
    let hue = 0;
    if (delta > 0) {
        hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
        hue = (hue * 60 + 360) % 360;
    }
    const saturation = Math.min(max === 0 ? 0 : delta / max, 0.7);
    const brightness = Math.min(Math.max(max, 0.45), 0.8);
    const chroma = brightness * saturation;
    const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
    const sector = Math.floor(hue / 60) % 6;
    const sectors: readonly Rgb[] = [[chroma, x, 0], [x, chroma, 0], [0, chroma, x], [0, x, chroma], [x, 0, chroma], [chroma, 0, x]];
    const [r1, g1, b1] = sectors[sector] ?? [0, 0, 0];
    const m = brightness - chroma;
    return [Math.round((r1 + m) * 255), Math.round((g1 + m) * 255), Math.round((b1 + m) * 255)];
}

/** MarqueeGrain's tile: 96 square, a 32-bit LCG's high byte as premultiplied white (unpremultiplied here). */
export function grainTile(): Uint8ClampedArray<ArrayBuffer> {
    const bytes = new Uint8ClampedArray(new ArrayBuffer(GRAIN_SIDE * GRAIN_SIDE * 4));
    let state = 0x9e3779b9;
    for (let pixel = 0; pixel < GRAIN_SIDE * GRAIN_SIDE; pixel++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const at = pixel * 4;
        bytes[at] = 255;
        bytes[at + 1] = 255;
        bytes[at + 2] = 255;
        bytes[at + 3] = state >>> 24;
    }
    return bytes;
}

let grainUrl: string | undefined;

function grainImage(): string | undefined {
    if (grainUrl === undefined) {
        const canvas = document.createElement("canvas");
        canvas.width = GRAIN_SIDE;
        canvas.height = GRAIN_SIDE;
        const context = canvas.getContext("2d");
        if (context === null) {
            return undefined;
        }
        context.putImageData(new ImageData(grainTile(), GRAIN_SIDE, GRAIN_SIDE), 0, 0);
        grainUrl = canvas.toDataURL("image/png");
    }
    return grainUrl;
}

/**
 * Tizen divergence (docs/parity-decisions.md): the light is drawn once per stage and holds still. Apple's 30 fps drift
 * and 1.4 s stage spring redrew the mesh and blended the full-screen canvas every frame, which stuttered the sign-in,
 * profile and account screens on a CPU-raster TV.
 */
export class MarqueeBackdrop {
    readonly element: HTMLElement;
    private readonly canvas: HTMLCanvasElement;
    private readonly context: CanvasRenderingContext2D | null;
    private readonly image: ImageData | undefined;
    private readonly tint: HTMLElement;
    private stage = 0;

    constructor() {
        this.element = document.createElement("div");
        this.element.className = "marquee-backdrop";
        this.element.setAttribute("aria-hidden", "true");
        this.element.setAttribute("data-stage", "0");
        this.canvas = document.createElement("canvas");
        this.canvas.className = "marquee-backdrop-light";
        this.canvas.width = BUFFER_WIDTH;
        this.canvas.height = BUFFER_HEIGHT;
        this.context = this.canvas.getContext("2d");
        this.image = this.context?.createImageData(BUFFER_WIDTH, BUFFER_HEIGHT);
        this.tint = document.createElement("div");
        this.tint.className = "marquee-backdrop-tint";
        const grain = document.createElement("div");
        grain.className = "marquee-backdrop-grain";
        const tile = grainImage();
        if (tile !== undefined) {
            grain.style.backgroundImage = `url("${tile}")`;
        }
        this.element.appendChild(this.canvas);
        this.element.appendChild(this.tint);
        this.element.appendChild(grain);
        this.draw();
    }

    /** 0 while choosing a server, 1 once one answered, 2 choosing a profile. */
    setStage(stage: number): void {
        if (stage === this.stage) {
            return;
        }
        this.stage = stage;
        this.element.setAttribute("data-stage", String(stage));
        this.draw();
    }

    /** The confirmed server's accent (`accent_color`), or none. */
    setAccent(accent: string | undefined): void {
        const rgb = accent === undefined ? undefined : clampedAccent(accent);
        if (rgb !== undefined) {
            const [r, g, b] = rgb;
            this.tint.style.backgroundImage = `radial-gradient(circle 1344px at 50% 16%, rgba(${r}, ${g}, ${b}, 0.32), rgba(${r}, ${g}, ${b}, 0))`;
        }
        this.tint.classList.toggle("marquee-backdrop-tint-on", rgb !== undefined);
    }

    destroy(): void {
        this.element.parentNode?.removeChild(this.element);
    }

    /** The mesh at the reference phase: the points where MeshGradient's drift starts. */
    private draw(): void {
        const image = this.image;
        if (this.context === null || image === undefined) {
            return;
        }
        const points = meshPoints(this.stage, 0);
        const colors = meshColors(this.stage);
        const data = image.data;
        for (let y = 0; y < BUFFER_HEIGHT; y++) {
            for (let x = 0; x < BUFFER_WIDTH; x++) {
                const [r, g, b] = sampleMesh((x + 0.5) / BUFFER_WIDTH, (y + 0.5) / BUFFER_HEIGHT, points, colors);
                const at = (y * BUFFER_WIDTH + x) * 4;
                data[at] = r;
                data[at + 1] = g;
                data[at + 2] = b;
                data[at + 3] = 255;
            }
        }
        this.context.putImageData(image, 0, 0);
    }
}
