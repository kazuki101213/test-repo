#!/usr/bin/env bash
# ローカルの PostgreSQL にマイグレーションを流して、RLS と SKU 採番を検証する。
# Supabase CLI がなくても動くよう、auth / storage スキーマはスタブで代用する。
#
#   sudo service postgresql start
#   supabase/tests/run.sh
set -euo pipefail

DB="${DB:-bussan_test}"
PSQL="${PSQL:-psql}"
HERE="$(cd "$(dirname "$0")" && pwd)"

dropdb --if-exists "$DB"
createdb "$DB"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/_supabase_stub.sql"
for f in "$HERE"/../migrations/*.sql; do
  echo "== $(basename "$f")"
  # The disposable CI database has cron/Vault stubs above. Extension binaries
  # are installed by Supabase in production, not by the plain postgres image.
  sed -E '/^create extension if not exists (pg_cron|pg_net) /Id' "$f" |
    $PSQL --single-transaction -v ON_ERROR_STOP=1 -q -d "$DB" -f -
done

# 2026-12-07 受取ボタン：以前からのテストは「追跡番号で検品中」の決まりで書かれているので、切り替えを外して流す。
# 受取ボタンの決まりは receive_button.sql（最後）で切り替えを入れて確かめる。
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -c "update app.workflow_flags set enabled=false where key='receive_button'"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/smoke.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/fba_registration_task_title.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_fba_auto_removal.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/app_owner_flag.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_payout_owner_flag.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/staff_roster_settings.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/receipt_overdue_report.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/malfunction_cause_rule.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/accessory_usage_reassignment.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/accessory_shared_fields.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/line_resend.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/line_photo_fallback.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/line_four_hour_dispatch.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/line_photo_auto_selection.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/product_family_accounting.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/product_catalog_owner.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/product_number_by_maker.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/product_place_by_later_maker.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/catalog_product_number_choice.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/product_number_move_on_edit.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/serial_delivery_invoice.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/delivery_invoice_category_rates.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/spare_holder_manufacturer.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/receipt_details_invoice.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/invoice_receipt_ai_check.sql"



$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/management_access.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/dated_sale_status.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/ten_state_workflow.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/paged_inventory_sync.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/resource_snapshot.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/state_specific_actions.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/seller_shipping_preferences.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/item_photo_thumbnails.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/explicit_spare_parent.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/draft_accessory_with_spare.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/accessory_spare_usage_note.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/malfunction_yahoo_receipt.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/spare_shipping_recipient.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/spare_shipping_sender_memo.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/packing_photos.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/four_account_sales.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/listing_photo_approval.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/inspection_receipt_tasks.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/accessory_receipt_evaluation_tasks.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/spare_receipt_evaluation.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/site_receipt_done.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/site_receipt_done_observations.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/dashboard_forecast_sold.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/dashboard_bodies_returns.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/spare_accessory_receipt_exclusion.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/listing_result_check.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/deliverer_workload_inventory.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/delivery_all_products_catalog.sql"

# アプリが読む列・関数がこのスキーマに存在するかを突き合わせる
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/malfunction_report_photos.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_fba_customer_returns.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_fba_removal_tracking.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/admin_sale_notifications.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_payout_by_fee_api.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_fee_expenses_daily.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_fee_failure_notice.sql"

DB="$DB" "$HERE/check-app-schema.py"

echo "すべて成功しました"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/review_return_tasks.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/packing_photo_notices.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/delivery_notice_completion.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/delivery_work_deadlines.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/listing_after_inspection.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/admin_work_deadlines.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/accessory_inspection_separate.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/yahoo_fault_template_condition.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/work_completion_dates.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/delivery_shipping_requests.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/admin_listing_task_delay.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/status_driven_notices_shipping_reminders.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/return_without_sales_days.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_fba_customer_returns.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/reflect_original_product_photos.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/malfunction_remote_transfer.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/shipping_dates_per_trade.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/accessory_deliverer_inheritance.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/spare_accessory_holder_identity.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/stop_inferred_unshipped_requests.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/retired_yahoo_action_push.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/listing_ai_keywords.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/explicit_damage_and_shipping_actions.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/close_verified_shipping_task.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/daily_shipping_notice.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/daily_sales_summary.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/dashboard_purchaser_metrics.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/admin_task_completion_sync.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/delivery_line.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/automatic_line_shipping.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/idle_push_dispatch.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/malfunction_message_notifications.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/complete_admin_malfunction_task.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/supplier_check_push.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/line_photo_listing_order.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/daily_marketplace_price.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/damage_report_yahoo_instructions.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/spare_shipping_management_completion.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/purchase_draft_to_spare.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/return_sku_original_cost.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/sku_total_cost.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/marketplace_accessory_receipt_readiness.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/marketplace_receipt_purchase_groups.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/yahoo_bundle_receipt_gate.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/admin_invoice_edit.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/watch_notice_ignore_item.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/shipping_receipt_label.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/invoice_delivery_check.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/receipt_duplicate_guard.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/invoice_approval_line.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/invoice_stalled_items.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/staff_line_notice.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/shops_order_products.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/shared_invoice_entry.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/auction_workday_fee.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/inventory_assignee_dates.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/expense_bulk_delete.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/nekopos_shipping.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_account_sales_channels.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/numbered_marketplace_accounts.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/verified_amazon_listing_submission.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_listing_reconciliation.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/marketplace_code_shipping_date.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/fba_completion_dispatch_date.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/fba_draft_verified_listing.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_self_dispatch_write.sql"

$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/partial_photo_delete_review.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/malfunction_return_request_task.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/reply_notice_expires_after_2_days.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/expense_recurring_drafts.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/scheduled_job_health.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/extension_stall_notices.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/mercari_category_map.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_size_lookup.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_battery_declarations.sql"
echo "amazon_battery_declarations ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/health_skip_new_products.sql"
echo "health_skip_new_products ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/price_patrol_one_round_no_gap.sql"
echo "price_patrol_one_round_no_gap ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/price_patrol_follow_owner.sql"
echo "price_patrol_follow_owner ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/purchase_match_same_asin.sql"
echo "purchase_match_same_asin ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_mercari_category_rules.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/receipt_price_follows_amazon.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/sale_notice_profit.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/purchase_draft_model_description.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/purchase_draft_variant_color.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/purchase_draft_work_stream.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/purchase_draft_require_date.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/purchase_payment_more_sources.sql"
echo "purchase_payment_more_sources ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/bundle_memo_at_register.sql"
echo "bundle_memo_at_register ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/yahoo_purchase_payment_date.sql"
echo "yahoo_purchase_payment_date ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/yahoo_paid_date_hourly.sql"
echo "yahoo_paid_date_hourly ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/yahoo_aucpay_payments.sql"
echo "yahoo_aucpay_payments ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/purchase_draft_purchaser.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/purchase_sellers.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/reduce_disk_io.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/catalog_asin_per_owner.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/retired_mercari1.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/receive_button.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/receive_all_markets.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/receive_requires_tracking.sql"
echo "receive_requires_tracking ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/mercari_delivered_with_tracking_receipt.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/mercari_arrival_own_reservation.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/receipt_after_tracking_10_days.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/receipt_malfunction_cause.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/purchase_model_space.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/catalog_amazon_price_final_serial.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/catalog_amazon_price_exclude_zero.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/listing_notes_service_grant.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/askul_login_to_sns_notify.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/marketplace_login_alerts.sql"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/askul_mail_expenses.sql"
echo "askul_mail_expenses ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/yahoo_bundle_auto_register.sql"
echo "listing_notes_service_grant ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/line_group_messages.sql"
echo "line_group_messages ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/line_group_dispatch.sql"
echo "line_group_dispatch ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/weekly_stalled_items_line.sql"
echo "weekly_stalled_items_line ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/line_group_image_text.sql"
echo "line_group_image_text ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/amazon_sold_listing_cleanup.sql"
echo "amazon_sold_listing_cleanup ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/bid_days_off.sql"
echo "bid_days_off ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/bid_workdays_invoice.sql"
echo "bid_workdays_invoice ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/product_box_contents.sql"
echo "product_box_contents ok"
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" -f "$HERE/remote_title_not_body.sql"
echo "remote_title_not_body ok"
