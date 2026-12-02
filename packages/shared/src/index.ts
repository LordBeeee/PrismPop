import { z } from 'zod';

export const VIDEO = { width: 1080, height: 1920, fps: 30 } as const;
export const AccountStatus = z.enum(['disconnected', 'connected', 'needs_reconnect', 'paused', 'banned']);
export const Timezone = z.string().max(80).refine((value) => {
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
}, 'Múi giờ không hợp lệ');
const AccountFields = z.object({
  display_name: z.string().trim().min(1).max(80),
  tiktok_username: z.string().trim().max(80).nullable().optional(),
  email_note: z.string().trim().max(254).nullable().optional(),
  phone_note: z.string().trim().max(40).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(30)).max(12),
  timezone: Timezone,
  status: z.enum(['disconnected', 'paused']),
  password: z.string().min(1).max(512).nullable().optional(),
  caption_template: z.string().max(2200),
  disable_comment: z.boolean(),
  disable_duet: z.boolean(),
  disable_stitch: z.boolean(),
  max_posts_per_day: z.number().int().min(1).max(15),
}).strict();
export const AccountInput = AccountFields.extend({
  tags: AccountFields.shape.tags.default([]), timezone: Timezone.default('Asia/Ho_Chi_Minh'),
  status: AccountFields.shape.status.default('disconnected'),
  caption_template: AccountFields.shape.caption_template.default('{title} #fyp'),
  disable_comment: AccountFields.shape.disable_comment.default(false),
  disable_duet: AccountFields.shape.disable_duet.default(true),
  disable_stitch: AccountFields.shape.disable_stitch.default(true),
  max_posts_per_day: AccountFields.shape.max_posts_per_day.default(1),
});
export const AccountPatch = AccountFields.partial();
export const SlotInput = z.object({
  local_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  days_mask: z.number().int().min(1).max(127).default(127),
  enabled: z.boolean().default(true),
}).strict();
export const SlotsInput = z.array(SlotInput).max(24).refine(
  (slots) => new Set(slots.map((slot) => slot.local_time)).size === slots.length,
  'Mỗi giờ chỉ được xuất hiện một lần',
);
export type AccountDraft = z.input<typeof AccountInput>;
export type Slot = z.infer<typeof SlotInput> & { id?: number };
export interface AccountSummary {
  id: string; display_name: string; tiktok_username: string | null;
  status: z.infer<typeof AccountStatus>; tags: string[]; timezone: string;
  auto_post: boolean; created_at: number; updated_at: number;
}
export interface AccountDetail extends AccountSummary {
  email_note: string | null; phone_note: string | null; notes: string | null;
  has_password: boolean; caption_template: string; disable_comment: boolean;
  disable_duet: boolean; disable_stitch: boolean; max_posts_per_day: number;
}
export interface Me {
  owner: { email: string }; session: { expires_at: number; stepup_until: number };
  email_stepup_available: boolean; timezone: string;
}
export interface ApiError { error: { code: string; message: string } }
export type StatsSnapshot = {
  taken_at: number; tiktok_video_id: string | null; video_title: string | null;
  followers: number | null; following: number | null; likes_total: number | null;
  video_count: number | null; views: number | null; likes: number | null;
  comments: number | null; shares: number | null; videos_truncated: number;
};

export type AccountStats = {
  source: string;
  status: 'ready' | 'pending' | 'disconnected' | 'missing_scopes';
  daily: StatsSnapshot[];
  videos: StatsSnapshot[];
};
