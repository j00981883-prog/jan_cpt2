# Weekly and monthly reporting

Open a capital project → **Progress Log**. Choose Weekly or Monthly, then **Save frequency**. Select the period, choose **Add / edit entry**, enter its actual spending and progress notes, and select **Save entry**.

- Monthly spending is one amount for the entire month's project period. It is not added to retained weekly entries or divided into weekly amounts.
- Only the saved reporting frequency contributes to dashboard, portfolio, chart, CSV, memo, and AI financial totals. Switching frequency preserves both sets of entries.
- Reporting periods follow the planned start date and duration. The first/last calendar month and final week may be partial periods. Planned spending is proportional to scheduled days; entered spending is never prorated.
- Calendar progress uses project dates. The count of logged weeks/months increases only after spending is reported. A passed planned finish is not evidence that work is actually complete.
- Blank spending is unknown; enter 0 explicitly for no spending. Weekly delay requires an explicit value. Monthly delay may remain blank and is shown as incomplete rather than confirmed zero.
- Failed saves retain the draft. Timed-out saves can be retried without creating duplicate entries. Concurrent conflicting edits require reopening the project.

## Storage and protections

Existing weekly entries stay in `weekly_actuals`. Monthly entries and the selected frequency live in `projects.meta.reportingLog` with version 1. The `save_project_reporting_log` RPC changes only one entry or the reporting frequency, under the signed-in editor's RLS permissions. It locks the project and relevant weekly row, compares expected values, preserves unrelated metadata, and recognizes successful retries.

Ordinary project saves preserve the current reporting metadata and only write weekly entries changed from their loaded baseline. Those changes also use the RPC. The AI and bulk update paths reject edits to weekly entries while Monthly is active.

JSON exports retain both logs. Import into an open project is paused if the file's reporting metadata differs, to avoid silently overwriting monthly history. Edit those values through Progress Log. CSV exports include the active log plus existing payment/grant sections.

## Validation, December 2, 2026

- Automated core, component, integration, AI evidence, and existing application tests.
- Live database transaction tests using synthetic users/projects, all rolled back: permission enforcement, explicit zero/unknown values, schedule membership, preservation, conflicts, retries, weekly removals, and monthly extension fields.
- Local browser sample: weekly/monthly selection, direct monthly amount, failed-save draft retention, successful retry, no double counting, desktop and 390-pixel phone layout. No real project spending was entered for testing.
- SQL migration: `20261202151827_project_reporting_log`; assistant Edge Function version 44, JWT verification retained.

Existing database advisor notices were present before this change: `field_last_visit` is a [security-definer view](https://supabase.com/docs/guides/database/database-linter?lint=0010_security_definer_view); `touch_updated_at` has a [mutable search path](https://supabase.com/docs/guides/database/database-linter?lint=0011_function_search_path_mutable); existing role/registration helpers are callable as security-definer functions; leaked-password protection is disabled. These existing items were not changed by this reporting feature. The new RPC is SECURITY INVOKER with an empty search path and no anonymous execute grant.
