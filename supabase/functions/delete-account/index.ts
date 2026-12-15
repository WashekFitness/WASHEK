import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

function isIgnorableStorageError(err: any) {
  const msg = String(err?.message || err?.error || "").toLowerCase();
  const code = String(err?.statusCode || err?.status || "");
  return (
    code === "404" ||
    msg.includes("not found") ||
    msg.includes("does not exist") ||
    msg.includes("no such bucket")
  );
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ success: false, error: "Method not allowed." }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey =
      Deno.env.get("SERVICE_ROLE_KEY") ||
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const stripeSecretKey = Deno.env.get("STRIPE_SECRET_KEY");

    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error("Supabase server configuration is incomplete.");
    }

    // 1. Authenticate caller via JWT
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return jsonResponse(
        { success: false, error: "Authentication is required." },
        401
      );
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });

    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    const {
      data: { user: authUser },
      error: authError,
    } = await supabaseAdmin.auth.getUser(token);

    if (authError || !authUser) {
      return jsonResponse(
        {
          success: false,
          error: "Your login session is invalid or has expired.",
        },
        401
      );
    }

    const userId = authUser.id;
    const cleanEmail = authUser.email
      ? String(authUser.email).toLowerCase().trim()
      : "";

    // Load profile before deleting records so active Stripe subscriptions can be canceled cleanly
    const { data: profile, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("id, stripe_customer_id, stripe_subscription_id")
      .eq("id", userId)
      .maybeSingle();

    if (profileError) {
      throw new Error(`Unable to load your account: ${profileError.message}`);
    }

    // Cancel any active Stripe subscription before deleting user data
    if (profile?.stripe_subscription_id && stripeSecretKey) {
      const subscriptionId = profile.stripe_subscription_id;
      const stripeResponse = await fetch(
        `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${stripeSecretKey}` },
        }
      );

      if (!stripeResponse.ok) {
        const stripeBody = await stripeResponse.text().catch(() => "");
        const alreadyCanceled =
          stripeResponse.status === 404 ||
          /resource_missing|no such subscription/i.test(stripeBody);

        if (!alreadyCanceled) {
          console.error(
            "[DELETE ACCOUNT] Stripe cancellation failed:",
            stripeResponse.status,
            stripeBody
          );
          throw new Error(
            "We could not cancel your subscription, so your account was not deleted. Please try again."
          );
        }
      }
    }

    // =========================================================================
    // EXACT REQUIRED HARD-DELETION SEQUENCE:
    //   Step A: List and delete EVERY file inside ${userId}/ in storage buckets
    //   Step B: Delete all user rows across all Postgres tables
    //   Step C: Call supabaseAdmin.auth.admin.deleteUser(userId)
    // =========================================================================

    // STEP A: Recursively list and delete all files under ${userId}/ in user-media (and legacy buckets if present)
    const configuredBucket = Deno.env.get("SUPABASE_MEDIA_BUCKET") || "user-media";
    const candidateBuckets = Array.from(
      new Set([configuredBucket, "user-media", "washek-media", "media", "avatars"].filter(Boolean))
    );

    const collectFilesUnderPrefix = async (
      bucket: string,
      prefix: string,
      outPaths: Set<string>,
      depth = 0
    ) => {
      if (!prefix || depth > 8) return;
      let offset = 0;
      const pageSize = 100;
      const subfolders: string[] = [];

      while (true) {
        const { data: items, error: listErr } = await supabaseAdmin.storage
          .from(bucket)
          .list(prefix, { limit: pageSize, offset });

        if (listErr) {
          if (!isIgnorableStorageError(listErr)) {
            throw new Error(
              `Storage list failed for ${bucket}/${prefix}: ${listErr.message}`
            );
          }
          break;
        }

        if (!Array.isArray(items) || items.length === 0) break;

        for (const item of items) {
          if (!item?.name) continue;
          const fullPath = `${prefix}/${item.name}`;
          if (!item.id) {
            subfolders.push(fullPath);
          } else {
            outPaths.add(fullPath);
          }
        }

        if (items.length < pageSize) break;
        offset += pageSize;
      }

      for (const sub of subfolders) {
        await collectFilesUnderPrefix(bucket, sub, outPaths, depth + 1);
      }
    };

    let storageFilesRemoved = 0;
    for (const bucket of candidateBuckets) {
      const filesToDelete = new Set<string>();
      await collectFilesUnderPrefix(bucket, userId, filesToDelete);

      const allPaths = Array.from(filesToDelete);
      for (let i = 0; i < allPaths.length; i += 100) {
        const batch = allPaths.slice(i, i + 100);
        const { error: removeError } = await supabaseAdmin.storage
          .from(bucket)
          .remove(batch);
        if (removeError && !isIgnorableStorageError(removeError)) {
          throw new Error(
            `Unable to wipe private storage files in ${bucket}: ${removeError.message}`
          );
        }
        storageFilesRemoved += batch.length;
      }

      // Verify folder is completely empty after deletion
      if (allPaths.length > 0) {
        const leftovers = new Set<string>();
        await collectFilesUnderPrefix(bucket, userId, leftovers);
        if (leftovers.size > 0) {
          throw new Error(
            `Storage cleanup incomplete in ${bucket}; ${leftovers.size} file(s) remain.`
          );
        }
      }
    }

    // STEP B: Explicitly delete all user rows across all Postgres tables
    const userIdTables = [
      "daily_ai_usage",
      "workout_logs",
      "nutrition_logs",
      "nutrition_entries",
      "saved_meals",
      "weight_history",
      "progress_photos",
      "movement_baselines",
      "form_analyses",
      "kael_messages",
      "kael_usage",
      "weekly_update_usage",
      "stripe_checkout_locks",
      "workout_programs",
      "user_settings",
      "contact_messages",
    ];

    for (const table of userIdTables) {
      try {
        await supabaseAdmin.from(table).delete().eq("user_id", userId);
      } catch {
        // Ignore optional tables that may not exist in an environment
      }
    }

    if (cleanEmail) {
      try {
        await supabaseAdmin
          .from("contact_messages")
          .delete()
          .eq("email", cleanEmail);
      } catch {
        // ignore
      }
    }

    const { error: profileDeleteErr } = await supabaseAdmin
      .from("profiles")
      .delete()
      .eq("id", userId);
    if (profileDeleteErr) {
      throw new Error(
        `Failed to delete user profile record: ${profileDeleteErr.message}`
      );
    }

    // STEP C: Completely wipe user from Supabase Auth (triggers ON DELETE CASCADE cleanup as well)
    const { error: deleteError } = await supabaseAdmin.auth.admin.deleteUser(
      userId
    );

    if (
      deleteError &&
      !/not found|user_not_found|404/i.test(deleteError.message || "")
    ) {
      throw new Error(
        `Unable to permanently delete your account: ${deleteError.message}`
      );
    }

    return jsonResponse({
      success: true,
      storageFilesRemoved,
      message: "Your account and all stored media & records have been permanently deleted.",
    });
  } catch (error: any) {
    console.error("[DELETE ACCOUNT] Unexpected error:", error);
    return jsonResponse(
      {
        success: false,
        error: error?.message || "Unable to delete your account.",
      },
      500
    );
  }
});
