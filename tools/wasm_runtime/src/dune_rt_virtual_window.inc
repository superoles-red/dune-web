/* Virtual SDL window for the standalone path-A runtime (``runtime.wasm`` +
 * JS import mocks).  Included at the end of ``dune_rt_abi.inc``, i.e. after
 * the pinned ``runtime/dune-runtime-v2.c`` preamble and every browser adapter,
 * so it can see the static ``em_cpu``/``em_host``/``em_window`` and the
 * adapter observers without changing the pinned preamble or the ABI layout.
 *
 * Why this exists
 * ---------------
 * The camera/tap/hover adapters (``runtime/adapters/em_web_camera.h``) read
 * the presentation geometry through ``SDL_GetWindowSize`` and
 * ``SDL_GetRendererOutputSize``.  Path A never calls ``run_main()``/
 * ``sdl_host_open()``, so ``em_host.window``/``em_host.renderer`` stay NULL and
 * ``em_web_camera_geometry()`` returns 0 before it ever looks at the frame.
 *
 * SDL2 is compiled *into* runtime.wasm (``-sUSE_SDL=2``); its entry points are
 * ordinary wasm functions, not ``env`` imports, so ``loader.mjs`` cannot mock
 * them from JS.  Instead the build links with
 * ``-Wl,--wrap=SDL_GetWindowSize``/``SDL_GetRendererOutputSize``/
 * ``SDL_SetWindowSize`` (and the high-DPI variants) and the wrappers below
 * answer with the virtual surface size whenever a virtual window is attached.
 * No real SDL window, renderer, texture or GL context is created: only the
 * geometry queries used by the pinned adapters are answered.
 *
 * ABI: this file adds exports only.  It does not add data segments to the ABI
 * descriptor, change ``DuneSaveState`` or touch any game/CPU state, so the
 * descriptor hash (``14d5224d...``) and the DSAV v2 layout are unchanged.
 */
#ifndef DUNE_RT_VIRTUAL_WINDOW_INC
#define DUNE_RT_VIRTUAL_WINDOW_INC

/* The virtual surface starts at the native 320x224 frame size; a host may
   resize it (the frame->CSS mapping is then done by the host itself). */
static int dune_virtual_window_width = 320;
static int dune_virtual_window_height = 224;
static int dune_virtual_window_attached = 0;
/* Non-NULL sentinels; never dereferenced by the wrappers below. */
static int dune_virtual_window_token = 1;
static int dune_virtual_renderer_token = 1;

/* Linker-provided aliases (``-Wl,--wrap=``). */
extern void __real_SDL_GetWindowSize(SDL_Window *window, int *w, int *h);
extern void __real_SDL_GetWindowSizeInPixels(SDL_Window *window, int *w, int *h);
extern void __real_SDL_GetWindowPosition(SDL_Window *window, int *x, int *y);
extern int __real_SDL_GetRendererOutputSize(SDL_Renderer *renderer, int *w, int *h);
extern void __real_SDL_SetWindowSize(SDL_Window *window, int w, int h);

void __wrap_SDL_GetWindowSize(SDL_Window *window, int *w, int *h) {
    if (dune_virtual_window_attached) {
        if (w) *w = dune_virtual_window_width;
        if (h) *h = dune_virtual_window_height;
        return;
    }
    __real_SDL_GetWindowSize(window, w, h);
}

/* SDL >= 2.26; the pinned emsdk SDL2 has it, the adapters do not call it yet,
 * but wrapping it keeps high-DPI builds honest. */
void __wrap_SDL_GetWindowSizeInPixels(SDL_Window *window, int *w, int *h) {
    if (dune_virtual_window_attached) {
        if (w) *w = dune_virtual_window_width;
        if (h) *h = dune_virtual_window_height;
        return;
    }
    __real_SDL_GetWindowSizeInPixels(window, w, h);
}

void __wrap_SDL_GetWindowPosition(SDL_Window *window, int *x, int *y) {
    if (dune_virtual_window_attached) {
        if (x) *x = 0;
        if (y) *y = 0;
        return;
    }
    __real_SDL_GetWindowPosition(window, x, y);
}

int __wrap_SDL_GetRendererOutputSize(SDL_Renderer *renderer, int *w, int *h) {
    if (dune_virtual_window_attached) {
        if (w) *w = dune_virtual_window_width;
        if (h) *h = dune_virtual_window_height;
        return 0;
    }
    return __real_SDL_GetRendererOutputSize(renderer, w, h);
}

void __wrap_SDL_SetWindowSize(SDL_Window *window, int w, int h) {
    if (dune_virtual_window_attached) {
        if (w > 0 && w <= 8192) dune_virtual_window_width = w;
        if (h > 0 && h <= 8192) dune_virtual_window_height = h;
        return;
    }
    __real_SDL_SetWindowSize(window, w, h);
}

/* Attach a virtual 320x224-equivalent window to the standalone runtime.
 *
 * Call after ``dune_rt_init()`` (which memsets ``em_host``) and after the game
 * module/ROM are installed; ``DuneHost.boot()`` does exactly that.  The pinned
 * adapters then see a non-NULL window/renderer with a valid surface size, so
 * ``dune_web_camera_geometry()`` succeeds and tap/pan/zoom/hover return real
 * context instead of 0.  Nothing is rendered through SDL: the host still owns
 * presentation through ``dune_web_frame_rgb()``.
 *
 * Returns 1.  Calling it again just updates the virtual size. */
EMSCRIPTEN_KEEPALIVE int dune_web_attach_virtual_window(int width, int height) {
    if (width < 1) width = 320;
    if (height < 1) height = 224;
    if (width > 8192) width = 8192;
    if (height > 8192) height = 8192;
    dune_virtual_window_width = width;
    dune_virtual_window_height = height;
    dune_virtual_window_attached = 1;
    em_window = 1;
    em_host.window = (SDL_Window *)&dune_virtual_window_token;
    em_host.renderer = (SDL_Renderer *)&dune_virtual_renderer_token;
    em_host.stopped = 0;
    em_host.error = 0;
    em_host.audio_device = 0;
    em_host.audio_running = 0;
    em_host.next_service = em_cpu.master_cycles;
    em_host.last_frame = UINT64_MAX;
#ifdef GENESIS_DUNE_MOUSE
    /* sdl_host_open() normally does this; without it every mouse helper is a
       no-op even though the geometry is valid. */
    em_host.dune_mouse.enabled = 1;
    if (!em_host.dune_view.zoom) em_host.dune_view.zoom = 100;
    em_host.dune_view.frame = UINT64_MAX;
    em_host.dune_view.camera_valid = 0;
    em_host.dune_view.pointer_valid = 0;
    em_host.dune_view.pan_frame = em_cpu.vdp.rendered_frames;
#endif
    /* Reuse the pinned resize hook: it invalidates the presentation frame and
       notifies the (wrapped) SDL window about the new surface size. */
    dune_web_resize(width, height);
    return 1;
}

EMSCRIPTEN_KEEPALIVE int dune_web_virtual_window_attached(void) {
    return dune_virtual_window_attached ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE int dune_web_virtual_window_width(void) {
    return dune_virtual_window_width;
}

EMSCRIPTEN_KEEPALIVE int dune_web_virtual_window_height(void) {
    return dune_virtual_window_height;
}

/* ------------------------------------------------------------------------- */
/* Software expanded mission overview (no SDL renderer)                     */
/* ------------------------------------------------------------------------- */
/* Path B draws the expanded camera view through SDL textures in
 * ``dune_view_draw()``.  Path A has no renderer, but the same world traversal
 * (``dune_view_build()``) is pure C and writes RGBA buffers into memory.
 *
 * This export composites that software view back into a 320x224 (virtual
 * window sized) RGBA frame exactly like ``dune_view_draw()``: the world is
 * scaled by ``layout.world_scale`` (the zoomed-out overview), then the native
 * 320x224 HUD overlay is alpha-blended on top at ``ui_scale``.  It lets the JS
 * host show the camera's pan/zoom result while rendering stays software.
 *
 * Presentation only: no game state is written; the world traversal runs on a
 * shadow CPU copied from ``em_cpu`` (as in path B).
 */
static uint8_t *dune_expanded_frame = NULL;
static size_t dune_expanded_frame_capacity = 0;
static unsigned dune_expanded_frame_width = 0;
static unsigned dune_expanded_frame_height = 0;
/* Presentation-only output scale: 1 = CSS pixels (desktop), 1/DPR = physical
   device pixels (phones, like the old engine canvas). 0 = automatic. */
static double dune_expanded_output_divisor = 0.0;

/* Re-centre the adapted map camera from the native camera before the next world
 * frame.  The pinned engine invalidates DuneView::camera_valid inside its
 * non-adapted SDL draw whenever a menu/transition screen is shown, so the
 * adapted camera is re-initialised from the native camera each time the world
 * is re-entered.  Path A never runs that draw, so the host calls this on every
 * non-world -> world presentation transition (mission start, return from
 * pause/options/building, next mission).  Without it the first expanded frame
 * of a mission reused a camera captured during the boot/menu frames (usually
 * 0,0), which put the mission map off-screen — the black map regression on the
 * phone.  Presentation only: no game state is touched. */
EMSCRIPTEN_KEEPALIVE void dune_web_reset_view_camera(void) {
    em_host.dune_view.camera_valid = 0;
    em_host.dune_view.pointer_valid = 0;
    em_host.dune_view.frame = UINT64_MAX;
    em_host.last_frame = UINT64_MAX;
    /* The JS host offsets the whole canvas by the published sub-pixel camera
       remainder.  That remainder belongs to the adapter's published camera, so
       invalidate it too: otherwise the stale remainder of the previous panned
       camera survives the re-centre and shifts the fresh map/flyover frame by
       the old pan distance. */
    em_camera_valid = 0;
}

EMSCRIPTEN_KEEPALIVE void dune_web_set_expanded_output_divisor(double divisor) {
    /* -1 is the old SDL presentation mode: the frame is the world raster itself
       (output scale = layout.world_scale) and the browser GPU scales it to the
       physical canvas. 1..4 are explicit CSS/device output scales. */
    dune_expanded_output_divisor = (divisor < 0.0) ? -1.0 : ((divisor > 0.0 && divisor <= 4.0) ? divisor : 0.0);
}

static void dune_expanded_black(uint8_t *dst, size_t pixels) {
    memset(dst, 0, pixels * 4u);
    for (size_t i = 0; i < pixels; ++i) dst[i * 4u + 3u] = 255u;
}

/* Frame geometry shared by the world frame and the screen-fixed HUD overlay.
 * Both must use exactly the same output resolution and HUD placement: the host
 * draws the world frame with the sub-pixel camera remainder, while the HUD
 * overlay is drawn at a fixed position (the credits/building panel must not
 * shake with the map). */
typedef struct {
    int width;
    int height;
    double out_scale;
    double world_scale;
    double hud_scale;
    DuneLayout layout;
} DuneExpandedGeometry;

static int dune_expanded_geometry(DuneExpandedGeometry *geometry) {
    if (!geometry) return 0;
    int w = dune_virtual_window_width;
    int h = dune_virtual_window_height;
    if (w <= 0 || h <= 0 || w > 2048 || h > 2048) return 0;
    DuneLayout layout = dune_view_host_layout(&em_host, &em_cpu, w, h);
    if (!layout.world_width || !layout.world_height) return 0;
    /* On a phone the CSS viewport is only ~1.34x the native 320px screen. If we
       compose the frame at CSS resolution, the world has to be resampled by a
       fractional factor and the result looks greasy. Compose it at the native
       HUD scale instead (320x693 for a tall phone) and let the browser's crisp
       pixelated CSS upscale do the enlargement, exactly like the untouched
       building/native screens. Desktop keeps its CSS-resolution frame. */
    double out_scale = 1.0;
    if (dune_expanded_output_divisor < 0.0 && layout.world_scale > 1e-6) out_scale = layout.world_scale;
    else if (dune_expanded_output_divisor > 0.0) out_scale = dune_expanded_output_divisor;
    else if (layout.ui_scale > 0.0 && layout.ui_scale < 2.0) out_scale = layout.ui_scale;
    int out_w = (int)((double)w / out_scale + 0.5);
    int out_h = (int)((double)h / out_scale + 0.5);
    if (out_w < 1) out_w = 1;
    if (out_h < 1) out_h = 1;
    if (out_w > 4096) out_w = 4096;
    if (out_h > 4096) out_h = 4096;
    geometry->width = out_w;
    geometry->height = out_h;
    geometry->out_scale = out_scale;
    geometry->world_scale = layout.world_scale / out_scale;
    geometry->hud_scale = layout.ui_scale / out_scale;
    geometry->layout = layout;
    return 1;
}

static uint8_t *dune_expanded_buffer(int w, int h) {
    size_t bytes = (size_t)w * (size_t)h * 4u;
    if (dune_expanded_frame_capacity < bytes) {
        uint8_t *grown = (uint8_t *)realloc(dune_expanded_frame, bytes);
        if (!grown) return NULL;
        dune_expanded_frame = grown;
        dune_expanded_frame_capacity = bytes;
    }
    return dune_expanded_frame;
}

/* Black out the world raster outside the playable mission rectangle.
 *
 * The adapted camera may overscan 20% past the native clamp so edge-row units
 * can be pulled away from the HUD. The world traversal still rasterises the
 * full map around the camera, so without this mask the player sees unreachable
 * map terrain in that strip. The reference old port cut the field off at the
 * mission rectangle: black surround, straight edge, HUD still on top (the mask
 * is applied before the HUD composite). Rectangle = native camera clamp words
 * ($E400/$E402, $E3FC/$E3FE) plus the native 320x224 viewport, exactly like the
 * white border line in the frontend.
 *
 * All four strips must be blacked: the map data may contain real-but-unreachable
 * terrain above/below the scrollable rectangle too (the user saw the map
 * continue past the grey top line). Rows outside the vertical span of the
 * rectangle are therefore filled completely, not just left/right of it. */
static void dune_expanded_playfield_mask(uint8_t *dst, int w, int h, const CPU *c,
                                         const DuneLayout *layout, double out_world_scale) {
    if (!c || !layout || !(out_world_scale > 0.0) || w <= 0 || h <= 0) return;
    int x_min = (int)dune_word(c, 0xe400);
    int x_max = (int)dune_word(c, 0xe402) + 320;
    int y_min = (int)dune_word(c, 0xe3fc);
    int y_max = (int)dune_word(c, 0xe3fe) + 224;
    if (!(x_max > x_min) || !(y_max > y_min)) return;
    int left = (int)lround(((double)x_min - (double)layout->left) * out_world_scale);
    int right = (int)lround(((double)x_max - (double)layout->left) * out_world_scale);
    int top = (int)lround(((double)y_min - (double)layout->top) * out_world_scale);
    int bottom = (int)lround(((double)y_max - (double)layout->top) * out_world_scale);
    if (left < 0) left = 0;
    if (top < 0) top = 0;
    if (right > w) right = w;
    if (bottom > h) bottom = h;
    if (right <= left || bottom <= top) {
        dune_expanded_black(dst, (size_t)w * (size_t)h);
        return;
    }
    const uint32_t black = 0xff000000u; /* little-endian RGBA: R=G=B=0, A=255 */
    uint32_t *pixels = (uint32_t *)dst;
    for (int y = 0; y < h; ++y) {
        uint32_t *row = pixels + (size_t)y * (size_t)w;
        if (y < top || y >= bottom) {
            /* Entire row is outside the mission rectangle (top/bottom overscan). */
            for (int x = 0; x < w; ++x) row[x] = black;
            continue;
        }
        for (int x = 0; x < left; ++x) row[x] = black;
        for (int x = right; x < w; ++x) row[x] = black;
    }
}

/* Nearest-neighbour copy of an RGB(A) source region into an RGBA destination
 * rect using doubles, the same scaling SDL_RenderCopyF applies. */
/* Bilinear upscale of the world raster. Nearest sampling on a fractional
   scale (e.g. 1.3375 CSS px per world pixel on a tall phone) duplicates rows
   and columns unevenly, which looks like a wavy "accordion"; the old SDL path
   let the browser filter it. Interpolate here instead. */
static void dune_expanded_world(uint8_t *dst, int w, int h, const uint8_t *src, int sw, int sh,
                                double scale, double offset_x, double offset_y) {
    if (!(scale > 0.0) || sw < 1 || sh < 1) return;
    /* Zooming out (scale < 1) must be area-filtered: point sampling a 2x larger
       world raster down into the native frame aliases units/terrain into the
       deformed mess seen at zoom 50. */
    if (offset_x == 0.0 && offset_y == 0.0 && scale < 1.0) {
        double inv = 1.0 / scale;
        for (int y = 0; y < h; ++y) {
            int y0 = (int)((double)y * inv);
            int y1 = (int)(((double)y + 1.0) * inv);
            if (y0 < 0) y0 = 0;
            if (y1 <= y0) y1 = y0 + 1;
            if (y1 > sh) y1 = sh;
            for (int x = 0; x < w; ++x) {
                int x0 = (int)((double)x * inv);
                int x1 = (int)(((double)x + 1.0) * inv);
                if (x0 < 0) x0 = 0;
                if (x1 <= x0) x1 = x0 + 1;
                if (x1 > sw) x1 = sw;
                unsigned r = 0, g = 0, b = 0, n = 0;
                for (int sy = y0; sy < y1; ++sy) {
                    for (int sx = x0; sx < x1; ++sx) {
                        size_t sq = ((size_t)sy * (size_t)sw + (size_t)sx) * 4u;
                        r += src[sq]; g += src[sq + 1u]; b += src[sq + 2u]; n += 1u;
                    }
                }
                size_t dq = ((size_t)y * (size_t)w + (size_t)x) * 4u;
                if (n) { dst[dq] = (uint8_t)(r / n); dst[dq + 1u] = (uint8_t)(g / n); dst[dq + 2u] = (uint8_t)(b / n); }
            }
        }
        return;
    }
    /* Integer scales (the native-resolution phone path uses 1:1) are copied
       exactly; interpolating at 1:1 would blend every pixel with its neighbour
       and look greasy. */
    double rounded = (double)((int)(scale + 0.5));
    if (offset_x == 0.0 && offset_y == 0.0 && scale >= 1.0 && fabs(scale - rounded) < 1e-9) {
        int step = (int)rounded;
        if (step == 1) {
            /* The phone path composes at the world raster's own resolution
               (divisor -1): this is a plain row copy.  The old per-pixel loop
               spent a cross-row division for every pixel; the memset/byte
               stores were a measurable part of the map's C time. */
            int copy_w = w < sw ? w : sw;
            for (int y = 0; y < h && y < sh; ++y) {
                memcpy(dst + (size_t)y * (size_t)w * 4u,
                       src + (size_t)y * (size_t)sw * 4u,
                       (size_t)copy_w * 4u);
            }
            return;
        }
        for (int y = 0; y < h; ++y) {
            int sy = y / step;
            if (sy >= sh) break;
            for (int x = 0; x < w; ++x) {
                int sx = x / step;
                if (sx >= sw) break;
                size_t sq = ((size_t)sy * (size_t)sw + (size_t)sx) * 4u;
                size_t dq = ((size_t)y * (size_t)w + (size_t)x) * 4u;
                dst[dq] = src[sq];
                dst[dq + 1u] = src[sq + 1u];
                dst[dq + 2u] = src[sq + 2u];
            }
        }
        return;
    }
    for (int y = 0; y < h; ++y) {
        double fy = ((double)y + 0.5) / scale - 0.5 + offset_y;
        if (fy < 0.0) fy = 0.0;
        int y0 = (int)fy;
        if (y0 >= sh) y0 = sh - 1;
        int y1 = y0 + 1 < sh ? y0 + 1 : y0;
        double ty = fy - y0;
        if (ty < 0.0) ty = 0.0;
        /* Sharpen the bilinear ramp: keep the centre of every texel flat and
           interpolate only across the edge. Pure bilinear looked washed out on
           a 1.3375 scale; pure nearest produced the wavy accordion. */
        ty = (ty - 0.5) * 3.5 + 0.5;
        if (ty < 0.0) ty = 0.0;
        if (ty > 1.0) ty = 1.0;
        for (int x = 0; x < w; ++x) {
            double fx = ((double)x + 0.5) / scale - 0.5 + offset_x;
            if (fx < 0.0) fx = 0.0;
            int x0 = (int)fx;
            if (x0 >= sw) x0 = sw - 1;
            int x1 = x0 + 1 < sw ? x0 + 1 : x0;
            double tx = fx - x0;
            if (tx < 0.0) tx = 0.0;
            tx = (tx - 0.5) * 3.5 + 0.5;
            if (tx < 0.0) tx = 0.0;
            if (tx > 1.0) tx = 1.0;
            size_t s00 = ((size_t)y0 * (size_t)sw + (size_t)x0) * 4u;
            size_t s10 = ((size_t)y0 * (size_t)sw + (size_t)x1) * 4u;
            size_t s01 = ((size_t)y1 * (size_t)sw + (size_t)x0) * 4u;
            size_t s11 = ((size_t)y1 * (size_t)sw + (size_t)x1) * 4u;
            size_t d = ((size_t)y * (size_t)w + (size_t)x) * 4u;
            for (int c = 0; c < 3; ++c) {
                double top = src[s00 + c] + (src[s10 + c] - src[s00 + c]) * tx;
                double bottom = src[s01 + c] + (src[s11 + c] - src[s01 + c]) * tx;
                dst[d + (size_t)c] = (uint8_t)(top + (bottom - top) * ty + 0.5);
            }
        }
    }
}

/* Filled rectangle into the expanded RGBA frame (minimap viewport brackets). */
static void dune_expanded_fill(uint8_t *dst, int w, int h, double x, double y,
                               double rw, double rh, uint8_t r, uint8_t g, uint8_t b) {
    int x0 = (int)x, y0 = (int)y;
    int x1 = (int)(x + rw), y1 = (int)(y + rh);
    if (x0 < 0) x0 = 0;
    if (y0 < 0) y0 = 0;
    if (x1 > w) x1 = w;
    if (y1 > h) y1 = h;
    for (int yy = y0; yy < y1; ++yy) {
        for (int xx = x0; xx < x1; ++xx) {
            size_t at = ((size_t)yy * (size_t)w + (size_t)xx) * 4u;
            dst[at] = r; dst[at + 1u] = g; dst[at + 2u] = b; dst[at + 3u] = 255u;
        }
    }
}

static void dune_expanded_hud(uint8_t *dst, int w, int h, const uint8_t *ui,
                              int src_x, int src_y, int src_w, int src_h,
                              double dst_x, double dst_y, double dst_w, double dst_h) {
    if (!(dst_w > 0.0) || !(dst_h > 0.0)) return;
    int x0 = (int)dst_x; if (x0 < 0) x0 = 0;
    int y0 = (int)dst_y; if (y0 < 0) y0 = 0;
    int x1 = (int)(dst_x + dst_w); if (x1 > w) x1 = w;
    int y1 = (int)(dst_y + dst_h); if (y1 > h) y1 = h;
    for (int y = y0; y < y1; ++y) {
        int v = src_y + (int)(((double)y - dst_y) * (double)src_h / dst_h);
        if (v < 0 || v >= src_y + src_h || v >= 224) continue;
        for (int x = x0; x < x1; ++x) {
            int u = src_x + (int)(((double)x - dst_x) * (double)src_w / dst_w);
            if (u < 0 || u >= src_x + src_w || u >= 320) continue;
            size_t s = ((size_t)v * 320u + (size_t)u) * 4u;
            unsigned alpha = ui[s + 3u];
            if (!alpha) continue;
            size_t d = ((size_t)y * (size_t)w + (size_t)x) * 4u;
            if (alpha == 255u) {
                /* The native HUD/text/brackets are opaque for almost every
                   pixel; skip the divide-heavy source-over math. */
                dst[d] = ui[s];
                dst[d + 1u] = ui[s + 1u];
                dst[d + 2u] = ui[s + 2u];
                dst[d + 3u] = 255u;
                continue;
            }
            /* Source-over with a destination that may be transparent (the HUD
               layer buffer) or opaque (a world frame). The weights match the
               old opaque-only blend when the destination alpha is 255. */
            unsigned dst_alpha = dst[d + 3u];
            unsigned dst_weight = (dst_alpha * (255u - alpha) + 127u) / 255u;
            unsigned out_alpha = alpha + dst_weight;
            if (out_alpha > 255u) out_alpha = 255u;
            if (!out_alpha) continue;
            dst[d] = (uint8_t)((ui[s] * alpha + dst[d] * dst_weight) / out_alpha);
            dst[d + 1u] = (uint8_t)((ui[s + 1u] * alpha + dst[d + 1u] * dst_weight) / out_alpha);
            dst[d + 2u] = (uint8_t)((ui[s + 2u] * alpha + dst[d + 2u] * dst_weight) / out_alpha);
            dst[d + 3u] = (uint8_t)out_alpha;
        }
    }
}

/* Screen-fixed HUD layer: the credits/building panel, the bottom panel and the
 * minimap viewport brackets, composited over a transparent buffer. The host
 * draws this layer WITHOUT the camera sub-pixel offset. Baking the HUD into the
 * world frame made the credits and building icons shake during a pan, because
 * the host translates the whole frame by the fractional camera remainder. */
static void dune_expanded_compose_hud(uint8_t *dst, const DuneExpandedGeometry *geometry) {
    int w = geometry->width;
    int h = geometry->height;
    double hud_scale = geometry->hud_scale;
    const uint8_t *ui = em_host.dune_view.ui;
    if (!ui) return;
    /* Portrait safe area for the native top HUD (credits / building list on the
       right). A standalone iPhone draws under the status bar; the shell measures
       the inset and publishes it as a fraction of the drawable height
       (em_web_map_hud_top_ratio). Only the HUD texture moves below the status
       bar: the mission world stays full-bleed to the top edge, exactly like the
       SDL presentation path. The safe area belongs to the HTML controls and the
       fixed HUD, not to the map picture. */
    double hud_top = em_web_map_hud_top(h);
    if (hud_top > 0.0) {
        /* Keep the shifted top HUD clear of the bottom HUD block. */
        double limit = (double)h - 80.0 * hud_scale - 1.0;
        if (hud_top > limit) hud_top = limit > 0.0 ? limit : 0.0;
    }
    /* Same placement as dune_view_draw(): HUD top 144px and bottom 80px. */
    double hud_w = 320.0 * hud_scale;
    double hud_x = (double)w - hud_w;
    dune_expanded_hud(dst, w, h, ui, 0, 0, 320, 144,
                      hud_x, hud_top, hud_w, 144.0 * hud_scale);
    dune_expanded_hud(dst, w, h, ui, 0, 144, 320, 80,
                      hud_x, (double)h - 80.0 * hud_scale, hud_w, 80.0 * hud_scale);
    /* The SDL presentation draws the minimap viewport rectangle as an 8-rect
       overlay after the HUD; path A composes it into this fixed layer too. */
    if (dune_view_map(&em_cpu)) {
        EmWebMinimap m = em_web_native_minimap(&em_cpu);
        if (m.visible) {
            EmWebMiniRect r = em_web_minimap_view(m, geometry->layout.left, geometry->layout.top,
                                                  geometry->layout.world_width, geometry->layout.world_height);
            double scale = hud_scale;
            double x = (double)w - 320.0 * scale + ((double)m.x + r.x) * scale;
            double y = (double)h - 224.0 * scale + ((double)m.y + r.y) * scale;
            double thick = scale < 1.0 ? 1.0 : scale;
            double rw = r.w * scale, rh = r.h * scale;
            double cw = fmin(3.0 * scale, (rw + thick) / 2.0);
            double ch = fmin(3.0 * scale, (rh + thick) / 2.0);
            dune_expanded_fill(dst, w, h, x, y, cw, thick, 220, 228, 240);
            dune_expanded_fill(dst, w, h, x + rw - cw, y, cw, thick, 220, 228, 240);
            dune_expanded_fill(dst, w, h, x, y + rh - thick, cw, thick, 220, 228, 240);
            dune_expanded_fill(dst, w, h, x + rw - cw, y + rh - thick, cw, thick, 220, 228, 240);
            dune_expanded_fill(dst, w, h, x, y, thick, ch, 220, 228, 240);
            dune_expanded_fill(dst, w, h, x + rw - thick, y, thick, ch, 220, 228, 240);
            dune_expanded_fill(dst, w, h, x, y + rh - ch, thick, ch, 220, 228, 240);
            dune_expanded_fill(dst, w, h, x + rw - thick, y + rh - ch, thick, ch, 220, 228, 240);
        }
    }
}

/* World frame: mission terrain, masked outside the playable rectangle. The
 * screen-fixed HUD is a separate layer (dune_web_expanded_hud_rgba) so the host
 * can keep it still while the world is translated by the sub-pixel camera
 * remainder. */
EMSCRIPTEN_KEEPALIVE const uint8_t *dune_web_expanded_frame_rgba(void) {
    if (!em_window || !em_host.window || !em_host.renderer ||
        !em_cpu.vdp.frame_width || !em_cpu.vdp.frame_height) return NULL;
    DuneExpandedGeometry geometry;
    if (!dune_expanded_geometry(&geometry)) return NULL;
    DuneView *view = &em_host.dune_view;
    /* The SDL presentation path (dune_view_draw) publishes the native cursor
       state before building the view.  Path A called dune_view_build directly,
       so the engine always rendered its default square cursor.  Replicate the
       SDL setup: the ordinary map cursor is hidden, only the carried-building
       placement preview may show it. */
    if (dune_view_map(&em_cpu)) dune_view_pointer(&em_host, &em_cpu);
    view->cursor_hidden = !em_web_cursor_preview(&em_cpu);
    view->cursor_valid = em_host.dune_mouse.point_world;
    view->cursor_x = em_host.dune_mouse.wx;
    view->cursor_y = em_host.dune_mouse.wy;
    if (!dune_view_build(view, &em_cpu, &geometry.layout)) return NULL;
    if (!view->pixels || !view->width || !view->height) return NULL;
    uint8_t *frame = dune_expanded_buffer(geometry.width, geometry.height);
    if (!frame) return NULL;
    /* When the world copy is an integer upscale that covers the whole output,
       every pixel is overwritten below; a full-frame black memset first is
       pure waste.  Keep it for downscale/cropped cases where gaps may remain. */
    int world_covers = geometry.world_scale >= 1.0
        && (double)view->width * geometry.world_scale + 1.0 >= (double)geometry.width
        && (double)view->height * geometry.world_scale + 1.0 >= (double)geometry.height;
    if (!world_covers) dune_expanded_black(frame, (size_t)geometry.width * (size_t)geometry.height);
    /* World sampling stays at the integer camera position (no per-pixel mixing,
       so small sprites do not shimmer). The fractional remainder is applied by
       the host to this frame only; the HUD layer is drawn without it. */
    dune_expanded_world(frame, geometry.width, geometry.height, view->pixels,
                        (int)view->width, (int)view->height, geometry.world_scale, 0.0, 0.0);
    /* Only the playable mission rectangle is visible: the overscan strip around
       it stays black and is cut straight. */
    dune_expanded_playfield_mask(frame, geometry.width, geometry.height, &em_cpu,
                                 &geometry.layout, geometry.world_scale);
    dune_expanded_frame_width = (unsigned)geometry.width;
    dune_expanded_frame_height = (unsigned)geometry.height;
    return frame;
}

/* Screen-fixed HUD layer for the current expanded frame. Must be called after
 * dune_web_expanded_frame_rgba() in the same display tick: that call builds the
 * native view and its UI layer, and this call only uploads the HUD pixels into
 * the shared frame buffer (transparent background, HUD/minimap composited). */
EMSCRIPTEN_KEEPALIVE const uint8_t *dune_web_expanded_hud_rgba(void) {
    if (!em_window || !em_host.window || !em_host.renderer ||
        !em_cpu.vdp.frame_width || !em_cpu.vdp.frame_height) return NULL;
    DuneExpandedGeometry geometry;
    if (!dune_expanded_geometry(&geometry)) return NULL;
    if (!em_host.dune_view.ui || !em_host.dune_view.width || !em_host.dune_view.height) return NULL;
    uint8_t *frame = dune_expanded_buffer(geometry.width, geometry.height);
    if (!frame) return NULL;
    memset(frame, 0, (size_t)geometry.width * (size_t)geometry.height * 4u);
    dune_expanded_compose_hud(frame, &geometry);
    dune_expanded_frame_width = (unsigned)geometry.width;
    dune_expanded_frame_height = (unsigned)geometry.height;
    return frame;
}

/* Presentation-only sub-pixel camera remainder (world pixels), consumed by the
   host to translate the canvas at display resolution without resampling. */
EMSCRIPTEN_KEEPALIVE uintptr_t dune_web_camera_subpixel_ptr(void) {
    static double out[2];
    out[0] = em_web_camera_sub_x();
    out[1] = em_web_camera_sub_y();
    return (uintptr_t)out;
}

EMSCRIPTEN_KEEPALIVE int dune_web_expanded_frame_width(void) {
    return (int)dune_expanded_frame_width;
}

EMSCRIPTEN_KEEPALIVE int dune_web_expanded_frame_height(void) {
    return (int)dune_expanded_frame_height;
}

/* One native machine step with the browser input observers that
   ``em_web_main_loop_work()`` normally runs before each instruction.  Path A
   drives the CPU from JS through ``dune_rt_machine_step()``, which does not
   observe queued mouse/tap/menu/campaign input; this export restores the
   path-B ordering exactly (same conditionals, same calls) for hosts that want
   programmatic touch input to reach the original game code.  Pure emulation
   (tests, differential runs) keeps using ``dune_rt_machine_step()``. */
EMSCRIPTEN_KEEPALIVE void dune_rt_web_step(void) {
#if defined(GENESIS_DUNE_MOUSE) && defined(GENESIS_SDL2)
    if (em_window && !em_cpu.fault) {
#ifdef EM_WEB_MODERN_INPUT
        if (!em_web_campaign_observe(&em_cpu)) {
            em_web_selection_observe();
            if (!em_web_menus_observe(&em_host.dune_mouse, &em_cpu) &&
                !em_web_menu_select_observe(&em_host.dune_mouse, &em_cpu))
                dune_mouse_observe(&em_host.dune_mouse, &em_cpu);
        }
#else
        dune_mouse_observe(&em_host.dune_mouse, &em_cpu);
#endif
    }
#endif
    machine_step(&em_cpu);
}

/* Run a block of translated instructions without crossing the JS<->wasm
   boundary for every instruction.  The same observers run before every step,
   so input/latency semantics are identical to calling dune_rt_web_step(). */
EMSCRIPTEN_KEEPALIVE void dune_rt_web_steps(int count) {
    if (count < 0) return;
    while (count-- > 0) dune_rt_web_step();
}

#endif /* DUNE_RT_VIRTUAL_WINDOW_INC */
