// Optional server half of a slide type (slides/<type>/server.ts). It fetches and caches outside
// data so the display never talks to other domains. Requests arrive at /api/slides/<type>/<path>.
export interface SlideRequest { method: string; path: string; query: URLSearchParams; body: unknown }
export interface SlideResponse { status: number; body: unknown }
export interface SlideServerPart {
  type: string;
  handle(req: SlideRequest): Promise<SlideResponse>;
}
