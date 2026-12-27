# Ad rule testing guide

VietStream AdClean filters ads from Vietnamese streaming pages. A rule is only useful if it removes the ad without breaking playback or hiding normal page controls.

## Before adding a rule

- Reproduce the ad on a clean browser profile or with other blockers disabled.
- Note the page type, such as home, search, episode, or player.
- Identify the smallest stable selector or network pattern that matches the ad.
- Check whether the same element is reused for legitimate content.

## After adding a rule

- Reload the page and confirm the ad is gone.
- Start playback and test pause, seek, volume, quality, and fullscreen controls.
- Visit a second page type to check for false positives.
- Resize to a mobile width, since ad containers often change position.
- Disable the new rule and confirm the ad returns, which proves the rule is responsible.

## Reporting a problem

Include the browser, extension or list version, page type, and a screenshot with private data hidden. Say whether playback still works, because a cosmetic issue and a broken player need different fixes.
