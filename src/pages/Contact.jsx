import { useState } from 'react';
import {
  Link,
  useNavigate,
} from 'react-router-dom';
import { BRAND_LOGO_SRC, handleBrandLogoError } from '@/lib/brandLogo';
import { useIsPublicLayout } from '@/components/layout/PublicPageLayout';
import { LEGAL_CONFIG } from '@/lib/legalConfig';

import {
  ArrowLeft,
  Mail,
  Send,
  CheckCircle2,
} from 'lucide-react';

import {
  Input,
} from '@/components/ui/input';

import {
  Textarea,
} from '@/components/ui/textarea';

import {
  Button,
} from '@/components/ui/button';

import {
  toast,
} from 'sonner';

import {
  supabaseApi,
} from '@/lib/supabaseApi';


export default function Contact() {
  const isPublicLayout = useIsPublicLayout();
  const navigate = useNavigate();

  const handleBack = () => {
    if (typeof window !== 'undefined' && window.history.state?.idx > 0) {
      navigate(-1);
      return;
    }
    navigate('/');
  };

  const [
    form,
    setForm,
  ] = useState({
    name: '',
    email: '',
    message: '',
  });


  const [
    submitting,
    setSubmitting,
  ] = useState(false);

  const [
    sentSuccess,
    setSentSuccess,
  ] = useState(false);


  const handleSubmit =
    async (
      event
    ) => {
      event.preventDefault();

      if (
        submitting
      ) {
        return;
      }


      const name =
        form.name.trim();

      const email =
        form.email.trim();

      const message =
        form.message.trim();


      if (!name) {
        toast.error('Name required', {
          description: 'Please enter your name.',
        });

        return;
      }


      if (!email) {
        toast.error('Email required', {
          description: 'Please enter your email address.',
        });

        return;
      }


      if (!message) {
        toast.error('Message required', {
          description: 'Please enter a message.',
        });

        return;
      }


      setSubmitting(
        true
      );


      try {
        await supabaseApi.email.send({
          name,
          email,
          message,
        });

        setForm({
          name: '',
          email: '',
          message: '',
        });

        setSentSuccess(true);

        toast.success('Message sent', {
          description:
            'Thank you for reaching out — we will get back to you as soon as possible.',
        });

      } catch (
        error
      ) {
        console.error(
          '[CONTACT] Email failed:',
          error
        );


        toast.error('Something went wrong', {
          description:
            error?.message ||
            `Please try emailing ${LEGAL_CONFIG.contactEmail} directly.`,
        });

      } finally {
        setSubmitting(
          false
        );
      }
    };


  return (
    <div
      className="
        relative
        z-0
        w-full
        px-5
        pb-4
        max-w-2xl
        mx-auto
      "
    >

      {/* Header (Desktop inside AppLayout) */}
      {!isPublicLayout && (
        <div
          className="
            relative
            z-30
            hidden
            sm:flex
            items-center
            gap-3
            mb-6
            pt-2
            pointer-events-auto
          "
        >

          <button
            type="button"
            onClick={handleBack}
            aria-label="Go back"
            className="
              relative
              z-40
              flex
              items-center
              justify-center
              w-11
              h-11
              shrink-0
              -ml-2
              rounded-xl
              text-muted-foreground
              hover:text-foreground
              hover:bg-muted/60
              active:bg-muted
              transition-colors
              pointer-events-auto
              touch-manipulation
              cursor-pointer
            "
          >

            <ArrowLeft
              className="
                w-5
                h-5
                pointer-events-none
              "
            />

          </button>


          <Link
            to="/"
            className="
              relative
              z-30
              flex
              items-center
              gap-2
              pointer-events-auto
            "
          >

            <img
              src={BRAND_LOGO_SRC}
              onError={handleBrandLogoError}
              alt="WASHEK"
              className="
                w-8
                h-8
                rounded-xl
                object-contain
                pointer-events-none
              "
            />

            <span className="
              font-heading
              font-bold
              text-sm
            ">
              WASHEK
            </span>

          </Link>

        </div>
      )}


      <h1 className="
        font-heading
        text-3xl
        font-bold
        tracking-tight
        mb-3
      ">
        Contact Us
      </h1>


      <p className="
        text-muted-foreground
        mb-8
      ">
        Questions, feedback, or partnership ideas?
        We'd love to hear from you.
      </p>


      <div className="space-y-6">

        {/* Direct email */}

        <a
          href={`mailto:${LEGAL_CONFIG.contactEmail}`}
          className="
            relative
            z-10
            flex
            items-center
            gap-3
            rounded-xl
            border
            border-border
            bg-card
            p-4
            hover:border-primary/40
            active:bg-muted/50
            transition-colors
            pointer-events-auto
            touch-manipulation
          "
        >

          <div className="
            w-10
            h-10
            rounded-xl
            bg-primary/15
            flex
            items-center
            justify-center
            shrink-0
          ">

            <Mail className="
              w-5
              h-5
              text-primary
              pointer-events-none
            " />

          </div>


          <div>

            <p className="
              font-semibold
              text-sm
            ">
              Email
            </p>

            <p className="
              text-xs
              text-muted-foreground
            ">
              {LEGAL_CONFIG.contactEmail}
            </p>

          </div>

        </a>


        {/* Contact form */}

        <form
          onSubmit={
            handleSubmit
          }
          className="
            relative
            z-10
            space-y-4
            rounded-xl
            border
            border-border
            bg-card
            p-5
          "
        >

          <h2 className="
            font-heading
            font-semibold
            text-lg
          ">
            Send a Message
          </h2>


          <div className="
            grid
            sm:grid-cols-2
            gap-3
          ">

            <div>

              <label className="
                text-xs
                font-medium
                text-muted-foreground
                mb-1.5
                block
              ">
                Name
              </label>

              <Input
                required
                value={
                  form.name
                }
                onChange={
                  (event) =>
                    setForm(
                      (previous) => ({
                        ...previous,
                        name:
                          event.target.value,
                      })
                    )
                }
                placeholder="Your name"
                autoComplete="name"
              />

            </div>


            <div>

              <label className="
                text-xs
                font-medium
                text-muted-foreground
                mb-1.5
                block
              ">
                Email
              </label>

              <Input
                required
                type="email"
                value={
                  form.email
                }
                onChange={
                  (event) =>
                    setForm(
                      (previous) => ({
                        ...previous,
                        email:
                          event.target.value,
                      })
                    )
                }
                placeholder="you@example.com"
                autoComplete="email"
              />

            </div>

          </div>


          <div>

            <label className="
              text-xs
              font-medium
              text-muted-foreground
              mb-1.5
              block
            ">
              Message
            </label>


            <Textarea
              required
              value={
                form.message
              }
              onChange={
                (event) =>
                  setForm(
                    (previous) => ({
                      ...previous,
                      message:
                        event.target.value,
                    })
                  )
              }
              placeholder="How can we help?"
              className="
                min-h-[120px]
                resize-none
              "
            />

          </div>


          <Button
            type="submit"
            disabled={
              submitting
            }
            className="
              relative
              z-10
              w-full
              h-11
              pointer-events-auto
              touch-manipulation
            "
          >

            {submitting ? (

              <span className="
                flex
                items-center
                gap-2
              ">

                <span className="
                  w-4
                  h-4
                  border-2
                  border-primary-foreground
                  border-t-transparent
                  rounded-full
                  animate-spin
                " />

                Sending…

              </span>

            ) : (

              <>

                Send Message

                <Send className="
                  ml-2
                  w-4
                  h-4
                " />

              </>

            )}

          </Button>

          {sentSuccess && (
            <div className="p-3.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-start gap-2.5 text-xs animate-in fade-in slide-in-from-bottom-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-sm">Message sent</p>
                <p className="mt-0.5 text-muted-foreground">Thank you for reaching out — we will get back to you as soon as possible.</p>
              </div>
            </div>
          )}

        </form>

      </div>

    </div>
  );
}
