# Telugu-first modals and mobile icon — 1.2.70

The OnePlus screenshots showed two concrete problems: the transparent legacy
icon was small and white-on-white in its launcher, and the player played Animal
in Telugu while NetMirror's truncated summary showed English/Hindi/Kannada.
MultiMovies with Telugu appeared below providers without it.

Server modals on native phone/TV and web now order supported, known-playable
Telugu sources before other sources, descending by best known quality; format
breaks equal-quality ties. Unsupported rows stay last. Provider groups inherit
the highest available Telugu quality. Summary languages put Telugu before the
three-language truncation, excluding unsupported rows and catalogue-only audio.
Individual disabled rows still describe their actual language. On-demand arrivals
recompute presentation without changing source IDs or automatic playback rank.

Audio modals put the section containing Telugu first, then Telugu inside it.
The section still says In this stream or Other servers; sorting never changes
the selected language or silently pairs audio. Existing click keys are retained.
Server/Audio initially open at the top instead of scrolling past the preferred
rows. TV focus follows a committed pick; a pending asynchronous pick must not
scroll back to the old language. Quality/subtitle focus behavior is unchanged.
Only modal content/focus was changed; seeker and the controls below it retain
their layout.

API26+ receives a dark adaptive icon with the existing white vector glyph. API25
retains the approved transparent legacy bitmap, including Fire OS6 on AFTMM.
One universal APK carries both through Android resource qualifiers. Exporter and
resource checks cover both branches. No TV installation is part of this task.

Validation: native menu, audio, focus-transition and icon resource tests; full
web suite (1,350 passed), component clicks preserving IDs/selected ticks, web
production build and lint (zero errors, two existing Player.jsx hook warnings).
Phone installation/screenshot evidence is recorded after the signed build.
Web source changes are local, not a production deployment.

## Installed phone evidence

Installed universal APK1.2.70 (83) with install-r on the OnePlus CPH2447/API36;
version verified and data preserved. Launcher screenshot confirms the dark
adaptive icon with a larger filled white glyph. Animal's Server root shows
Telugu first in NetMirror, CastleTV, Mapple and MultiMovies summaries. Its
MultiMovies drill-in shows four known Telugu480p choices above Hindi/Malayalam
1080p options. Quality sorting among Telugu choices is covered by fixtures
with480/1080/2160p options; the live inventory at this check exposed480p Telugu.

Evidence outside the repo:
- /private/tmp/chitram-mobile-170-icon.png
- /private/tmp/chitram-mobile-170-server.png
- /private/tmp/chitram-mobile-170-multimovies.png

The phone was briefly in use, then explicitly made available again. ADB later
disconnected (only emulator-5554 remained; mDNS found no phone) before the final
Audio modal screenshot could be obtained. Audio ordering/click identity and
pending-selection behavior passed native/web tests; final live Audio screenshot
remains unverified. Screenshots named audio-final/check did NOT show the Audio
modal and must not be treated as proof. No TV installation or web/backend
deployment, commit or push occurred in this task.
