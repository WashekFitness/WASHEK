import { useState } from 'react';
import {
  Link,
} from 'react-router-dom';
import { BRAND_LOGO_SRC, handleBrandLogoError } from '@/lib/brandLogo';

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
            'Please try emailing washekfitness@gmail.com directly.',
        });

      } finally {
        setSubmitting(
          false
        );
      }
    };


  return (
    <div className="relative z-0 w-full px-4 sm:px-6 pb-16 pt-2 max-w-2xl mx-auto space-y-6 animate-in fade-in duration-300">
      {/* Top Header */}
      <div className="relative z-30 flex items-center gap-3 pt-2 pointer-events-auto">
        <Link
          to="/"
          aria-label="Back to home"
          className="relative z-40 flex items-center justify-center w-10 h-10 -ml-2 rounded-2xl text-muted-foreground hover:text-foreground hover:bg-secondary/80 active:bg-secondary transition-colors pointer-events-auto touch-manipulation border border-border/60"
        >
          <ArrowLeft className="w-5 h-5 pointer-events-none" />
        </Link>

        <Link
          to="/"
          className="relative z-30 flex items-center gap-3 pointer-events-auto"
        >
          <img
            src={BRAND_LOGO_SRC}
            onError={handleBrandLogoError}
            alt="WASHEK"
            className="w-9 h-9 rounded-xl object-contain pointer-events-none"
          />
          <span className="font-heading font-black text-lg tracking-wide text-foreground">
            WASHEK
          </span>
        </Link>
      </div>

      <div>
        <h1 className="font-heading text-3xl sm:text-4xl font-black tracking-tight mb-2 text-foreground">
          Athlete Concierge & Support
        </h1>
        <p className="text-sm sm:text-base text-muted-foreground">
          Direct inquiries, coaching consultations, and athlete support.
        </p>
      </div>

      <div className="space-y-6">
        {/* Direct email card */}
        <a
          href="mailto:washekfitness@gmail.com"
          className="relative z-10 flex items-center gap-4 rounded-3xl border border-border/80 bg-card p-5 sm:p-6 hover:border-primary/50 shadow-xl hover:shadow-2xl transition-all pointer-events-auto touch-manipulation group"
        >
          <div className="w-12 h-12 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0 group-hover:scale-105 group-hover:bg-primary group-hover:text-primary-foreground transition-all text-primary shadow-xs">
            <Mail className="w-6 h-6 pointer-events-none" />
          </div>

          <div className="min-w-0">
            <p className="font-heading font-black text-base text-foreground group-hover:text-primary transition-colors">
              Direct Executive Support
            </p>
            <p className="text-xs sm:text-sm font-mono text-muted-foreground mt-0.5">
              washekfitness@gmail.com
            </p>
          </div>
        </a>

        {/* Contact form */}
        <form
          onSubmit={handleSubmit}
          className="relative z-10 space-y-5 rounded-3xl border border-border/80 bg-card p-6 sm:p-8 shadow-xl"
        >
          <h2 className="font-heading font-black text-xl text-foreground">
            Send an Athlete Inquiry
          </h2>

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-mono uppercase tracking-wider font-semibold text-muted-foreground mb-1.5 block">
                Athlete Name
              </label>
              <Input
                required
                value={form.name}
                onChange={(event) =>
                  setForm((previous) => ({
                    ...previous,
                    name: event.target.value,
                  }))
                }
                placeholder="Adrian Washek"
                autoComplete="name"
                className="h-11 rounded-2xl bg-secondary/30 border-border/70 text-sm focus:border-primary"
              />
            </div>

            <div>
              <label className="text-xs font-mono uppercase tracking-wider font-semibold text-muted-foreground mb-1.5 block">
                Email Address
              </label>
              <Input
                required
                type="email"
                value={form.email}
                onChange={(event) =>
                  setForm((previous) => ({
                    ...previous,
                    email: event.target.value,
                  }))
                }
                placeholder="athlete@washek.com"
                autoComplete="email"
                className="h-11 rounded-2xl bg-secondary/30 border-border/70 text-sm focus:border-primary"
              />
            </div>
          </div>

          <div>
            <label className="text-xs font-mono uppercase tracking-wider font-semibold text-muted-foreground mb-1.5 block">
              Inquiry / Directive
            </label>
            <Textarea
              required
              value={form.message}
              onChange={(event) =>
                setForm((previous) => ({
                  ...previous,
                  message: event.target.value,
                }))
              }
              placeholder="Describe your inquiry, program question, or feedback..."
              className="min-h-[130px] resize-none rounded-2xl bg-secondary/30 border-border/70 text-sm focus:border-primary p-3.5"
            />
          </div>

          <Button
            type="submit"
            disabled={submitting}
            className="relative z-10 w-full h-12 rounded-2xl font-heading font-black text-sm tracking-wider uppercase pointer-events-auto touch-manipulation bg-primary text-primary-foreground hover:bg-primary/90 shadow-md shadow-primary/25 cursor-pointer"
          >
            {submitting ? (
              <span className="flex items-center gap-2">
                <span className="w-4 h-4 border-2 border-primary-foreground border-t-transparent rounded-full animate-spin" />
                Transmitting…
              </span>
            ) : (
              <>
                Transmit Message
                <Send className="ml-2 w-4 h-4" />
              </>
            )}
          </Button>

          {sentSuccess && (
            <div className="p-4 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-start gap-3 text-xs animate-in fade-in slide-in-from-bottom-2">
              <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
              <div>
                <p className="font-heading font-bold text-sm">Message Transmitted Successfully</p>
                <p className="mt-1 text-muted-foreground leading-relaxed">
                  Thank you for reaching out — our team and Coach Kael will review your inquiry promptly.
                </p>
              </div>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
