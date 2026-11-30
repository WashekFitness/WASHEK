import "jsr:@supabase/functions-js/edge-runtime.d.ts";

import {
  createClient,
} from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods":
    "POST, OPTIONS",
};

function jsonResponse(
  body: Record<string, unknown>,
  status = 200
) {
  return new Response(
    JSON.stringify(body),
    {
      status,
      headers: {
        ...corsHeaders,
        "Content-Type":
          "application/json",
      },
    }
  );
}

Deno.serve(
  async (req) => {
    if (req.method === "OPTIONS") {
      return new Response(
        "ok",
        {
          headers:
            corsHeaders,
        }
      );
    }

    if (req.method !== "POST") {
      return jsonResponse(
        {
          success: false,
          error:
            "Method not allowed.",
        },
        405
      );
    }

    try {
      const supabaseUrl =
        Deno.env.get(
          "SUPABASE_URL"
        );

      const serviceRoleKey =
        Deno.env.get(
          "SERVICE_ROLE_KEY"
        ) ||
        Deno.env.get(
          "SUPABASE_SERVICE_ROLE_KEY"
        );

      const stripeSecretKey =
        Deno.env.get(
          "STRIPE_SECRET_KEY"
        );

      if (
        !supabaseUrl ||
        !serviceRoleKey
      ) {
        throw new Error(
          "Supabase server configuration is incomplete."
        );
      }

      /*
       * ----------------------------------------------------------
       * AUTHENTICATE THE REQUEST
       * ----------------------------------------------------------
       */

      const authHeader =
        req.headers.get(
          "Authorization"
        );

      if (!authHeader) {
        return jsonResponse(
          {
            success: false,
            error:
              "Authentication is required.",
          },
          401
        );
      }

      const supabaseAdmin =
        createClient(
          supabaseUrl,
          serviceRoleKey,
          {
            auth: {
              autoRefreshToken:
                false,
              persistSession:
                false,
            },
          }
        );

      const token =
        authHeader.replace(
          /^Bearer\s+/i,
          ""
        );

      const {
        data: {
          user: authUser,
        },
        error: authError,
      } =
        await supabaseAdmin.auth.getUser(
          token
        );

      if (
        authError ||
        !authUser
      ) {
        return jsonResponse(
          {
            success: false,
            error:
              "Your login session is invalid or has expired.",
          },
          401
        );
      }

      const userId =
        authUser.id;

      /*
       * ----------------------------------------------------------
       * LOAD PROFILE
       * ----------------------------------------------------------
       */

      const {
        data: profile,
        error: profileError,
      } =
        await supabaseAdmin
          .from("profiles")
          .select(
            "id, stripe_customer_id, stripe_subscription_id"
          )
          .eq(
            "id",
            userId
          )
          .maybeSingle();

      if (profileError) {
        throw new Error(
          `Unable to load your account: ${profileError.message}`
        );
      }

      /*
       * ----------------------------------------------------------
       * CANCEL STRIPE SUBSCRIPTION
       *
       * Account deletion must not leave a live subscription
       * charging the user after their account is gone.
       * ----------------------------------------------------------
       */

      if (
        profile?.stripe_subscription_id
      ) {
        if (!stripeSecretKey) {
          console.warn(
            "[DELETE ACCOUNT] STRIPE_SECRET_KEY not configured in edge environment; continuing account deletion."
          );
        } else {
          const subscriptionId =
            profile.stripe_subscription_id;

          const stripeResponse =
            await fetch(
              `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(
                subscriptionId
              )}`,
              {
                method:
                  "DELETE",
                headers: {
                  Authorization:
                    `Bearer ${stripeSecretKey}`,
                },
              }
            );

          if (
            !stripeResponse.ok
          ) {
            let stripeBody =
              "";

            try {
              stripeBody =
                await stripeResponse.text();
            } catch {
              stripeBody =
                "";
            }

            const alreadyCanceled =
              stripeResponse.status === 404 ||
              /resource_missing|no such subscription/i.test(
                stripeBody
              );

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
      }

      /*
       * ----------------------------------------------------------
       * DELETE PRIVATE USER STORAGE
       *
       * Files are stored under the user's UUID directory.
       * Best-effort removal so missing buckets or empty folders
       * never block Auth deletion.
       * ----------------------------------------------------------
       */

      const bucket =
        Deno.env.get(
          "SUPABASE_MEDIA_BUCKET"
        ) ||
        "user-media";

      async function removeStorageFolder(
        prefix: string
      ) {
        try {
          const pathsToDelete:
            string[] = [];

          let offset =
            0;

          const pageSize =
            100;

          while (true) {
            const {
              data: files,
              error: listError,
            } =
              await supabaseAdmin.storage
                .from(bucket)
                .list(
                  prefix,
                  {
                    limit:
                      pageSize,
                    offset,
                  }
                );

            if (listError) {
              console.warn(
                "[DELETE ACCOUNT] Storage list note:",
                listError.message
              );
              return;
            }

            if (
              !files ||
              files.length === 0
            ) {
              break;
            }

            for (
              const file of files
            ) {
              if (
                !file.id &&
                file.name
              ) {
                await removeStorageFolder(
                  `${prefix}/${file.name}`
                );
              } else if (
                file.name
              ) {
                pathsToDelete.push(
                  `${prefix}/${file.name}`
                );
              }
            }

            if (
              files.length <
              pageSize
            ) {
              break;
            }

            offset +=
              pageSize;
          }

          if (
            pathsToDelete.length
          ) {
            const {
              error:
                removeError,
            } =
              await supabaseAdmin.storage
                .from(bucket)
                .remove(
                  pathsToDelete
                );

            if (
              removeError
            ) {
              console.warn(
                "[DELETE ACCOUNT] Storage remove note:",
                removeError.message
              );
            }
          }
        } catch (storageErr) {
          console.warn(
            "[DELETE ACCOUNT] Storage cleanup note:",
            storageErr
          );
        }
      }

      await removeStorageFolder(
        userId
      );

      /*
       * ----------------------------------------------------------
       * EXPLICITLY CLEAR USER DATA TABLES BEFORE AUTH DELETION
       * ----------------------------------------------------------
       */

      const userIdTables = [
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
        "program_week_generations",
        "program_week_generation",
        "stripe_checkout_locks",
        "workout_programs",
        "user_settings",
        "contact_messages",
      ];

      for (const table of userIdTables) {
        try {
          await supabaseAdmin
            .from(table)
            .delete()
            .eq("user_id", userId);
        } catch {
          // ignore tables that don't exist or use another column
        }
      }

      if (authUser.email) {
        try {
          await supabaseAdmin
            .from("contact_messages")
            .delete()
            .eq(
              "email",
              authUser.email.toLowerCase().trim()
            );
        } catch {
          // ignore
        }
      }

      try {
        await supabaseAdmin
          .from("profiles")
          .delete()
          .eq("id", userId);
      } catch {
        // ignore
      }

      /*
       * ----------------------------------------------------------
       * DELETE AUTH USER
       * ----------------------------------------------------------
       */

      const {
        error:
          deleteError,
      } =
        await supabaseAdmin.auth.admin.deleteUser(
          userId
        );

      if (
        deleteError &&
        !/not found|user_not_found|404/i.test(
          deleteError.message || ""
        )
      ) {
        throw new Error(
          `Unable to permanently delete your account: ${deleteError.message}`
        );
      }

      return jsonResponse({
        success: true,
        message:
          "Your account has been permanently deleted.",
      });
    } catch (error) {
      console.error(
        "[DELETE ACCOUNT] Unexpected error:",
        error
      );

      return jsonResponse(
        {
          success: false,
          error:
            error?.message ||
            "Unable to delete your account.",
        },
        500
      );
    }
  }
);
