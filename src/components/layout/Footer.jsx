import { Link } from 'react-router-dom';
import { BRAND_LOGO_SRC, handleBrandLogoError } from '@/lib/brandLogo';


function Footer() {
  return (
    <footer
      className="
        mt-4
        sm:mt-6
        border-t
        border-border/80
        dark:border-white/[0.08]
        pt-4
        sm:pt-5
        pb-2
        sm:pb-2
      "
    >

      <div
        className="
          flex
          flex-col
          sm:flex-row
          items-center
          justify-between
          gap-2
          sm:gap-4
        "
      >

        {/* BRAND */}

        <div className="flex items-center gap-2">

          <img
            src={BRAND_LOGO_SRC}
            onError={handleBrandLogoError}
            alt="WASHEK"
            className="
              w-6
              h-6
              rounded-lg
              object-contain
            "
          />

          <span
            className="
              font-heading
              font-semibold
              text-xs
              text-muted-foreground
            "
          >
            WASHEK
          </span>

        </div>


        {/* FOOTER LINKS */}

        <nav
          aria-label="Footer navigation"
          className="
            flex
            items-center
            justify-center
            gap-1
            pb-0
          "
        >

          <Link
            to="/about"
            className="
              inline-flex
              min-h-9
              sm:min-h-10
              min-w-20
              sm:min-w-24
              items-center
              justify-center
              rounded-lg
              px-3
              sm:px-4
              py-1.5
              text-sm
              font-medium
              text-muted-foreground
              transition-colors
              hover:bg-muted/50
              hover:text-foreground
              active:bg-muted
            "
          >
            About
          </Link>


          <Link
            to="/contact"
            className="
              inline-flex
              min-h-9
              sm:min-h-10
              items-center
              justify-center
              rounded-lg
              px-3
              py-1.5
              text-sm
              font-medium
              text-muted-foreground
              transition-colors
              hover:bg-muted/50
              hover:text-foreground
              active:bg-muted
            "
          >
            Contact
          </Link>

          <Link
            to="/terms"
            className="
              inline-flex
              min-h-9
              sm:min-h-10
              items-center
              justify-center
              rounded-lg
              px-3
              py-1.5
              text-xs
              font-medium
              text-muted-foreground
              transition-colors
              hover:bg-muted/50
              hover:text-foreground
              active:bg-muted
            "
          >
            Terms
          </Link>

          <Link
            to="/privacy"
            className="
              inline-flex
              min-h-9
              sm:min-h-10
              items-center
              justify-center
              rounded-lg
              px-3
              py-1.5
              text-xs
              font-medium
              text-muted-foreground
              transition-colors
              hover:bg-muted/50
              hover:text-foreground
              active:bg-muted
            "
          >
            Privacy
          </Link>

        </nav>

      </div>

    </footer>
  );
}


export default Footer;
