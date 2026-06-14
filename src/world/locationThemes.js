// locationThemes.js — the SHARED DATA CONTRACT for the per-location 3D scene
// system. ONE frozen table, keyed EXACTLY by the four sim location keys
// (suburbs / downtown / oldsquare / stadium), that every downstream WORLD
// module READS (never edits):
//
//   • StreetScene  — ground/road/sidewalk palette, the buildings InstancedMesh
//                    skyline (palette/count/height/width/depth/spanX), the prop
//                    loadout, and the signature `landmarks` builder ids.
//   • Traffic      — per-location regular roster + weights + body colors, the
//                    celebrity roster (existing + NEW kind ids), celeb toast
//                    labels, celeb Sfx cue names, bus body color, celeb/bus
//                    chances, and spawn cadence band.
//   • DayNightCycle— a SUBTLE skyTint nudge (top/bottom/fog + strength) composed
//                    AFTER the day arc + weather, so each venue reads a hair
//                    different without breaking the lighting model.
//   • Customers    — per-location ambient pedestrian `pedWear` / `pedSkin`
//                    palettes (so the suburbs crowd dresses unlike the stadium).
//   • main.js      — the per-location `welcomeToast`.
//
// PRESENTATION DATA ONLY. This module imports NOTHING (no three, no EventBus,
// no sim/balance). It is a plain frozen object of hex colors, numbers, string
// ids and copy. It NEVER touches sim state, decide(), the ledger or BusinessDay
// — moving the stand is a sim decision; this table only re-skins the diorama
// the sim already chose. The four keys here MIRROR balance.js LOCATIONS but the
// PERSONALITY (rent/traffic/patience/wtp) lives in balance.js and is the canon;
// the values here only AMPLIFY that personality visually:
//   suburbs   — sleepy, patient, leafy, low pastel skyline, almost no celebs.
//   downtown  — impatient lunch crowd, tall cool glass towers, mid celebs.
//   oldsquare — big easygoing tourist crowd, warm terracotta, SLOW cadence.
//   stadium   — biggest/thirstiest/zero patience, bold team colors, HIGH celebs.
//
// CONTRACT NOTES FOR DOWNSTREAM AGENTS (build EXACTLY to these ids):
//   • traffic.regular kinds are EXISTING Traffic archetypes ONLY:
//       'sedan' | 'hatchback' | 'pickup' | 'van' | 'bus'
//     (regularWeights, if present, is the SAME length as regular.)
//   • traffic.celebs MIX existing celeb ids ('pizzaRocket' | 'cyberWedge' |
//     'monster') with the NEW celeb kind ids defined below. Traffic.js must add
//     each NEW kind to its KIND/_shape switch, reusing the pooled primitives
//     (body/cabin/hatch/bed/tallBox/wedge/wheels/monsterWheels) plus AT MOST a
//     couple of small new Palette-cached parts. Each NEW celeb EVOKES via shape
//     + color only — NO trademark logos or text.
//   • Every celebSoundKey value is a zero-arg Sfx method NAME that Sfx.js must
//     implement (same throwaway-node, fail-silent shape as celebChime()).
//     main.js maps onCelebrity(kind) -> Sfx[celebSoundKey[kind]]() + a toast.
//   • landmarks values are builder ids StreetScene implements (geometry from the
//     shared Palette; the ONLY scene-owned GPU resource stays the buildings
//     InstancedMesh — landmarks are plain pooled meshes/groups).
//   • props.loadout: base ids 'lamp' | 'bench' | 'tree' | 'trash' map to the
//     existing StreetScene prop builders; the extra ids are NEW signature props
//     StreetScene must add (Palette-cached primitives).
//   • skyTint.strength is 0..1 — KEEP IT SUBTLE. DayNightCycle lerps the day-arc
//     top/bottom/fog colors toward these tints by `strength` AFTER weather, so a
//     low strength preserves the established lighting feel.
//
// The exported RUNNING_GAG is a SINGLE cross-location vehicle (see its doc): a
// recurring lost-tourist van that can roll through ANY location with a generic,
// funny toast. Traffic.js folds its kind into the celeb roll at every venue.

// ---------------------------------------------------------------------------
// RUNNING GAG — one recurring vehicle that can appear at ANY location.
// ---------------------------------------------------------------------------
// A perpetually-lost tourist van (roof rack piled with luggage, map flapping)
// that wanders into every venue, clearly in the wrong place. It is rolled as a
// rare celebrity at EVERY location (Traffic.js should give it a small flat
// cross-location chance layered on the celeb roll, independent of each venue's
// own celeb roster), so the joke pays off no matter where the player sets up.
// Reuses the van silhouette (tallBox + cabin) plus a small Palette-cached roof
// luggage box — no logos/text, evoke-only.
export const RUNNING_GAG = Object.freeze({
  kind: 'lostTouristVan',
  label: "A lost tourist van asks if this is the freeway.",
  soundKey: 'touristHonk',          // Sfx.touristHonk() — a meek double toot
  // Empty array is the SENTINEL for "every location". Traffic.js treats this as
  // an any-venue spawn rather than per-roster.
  locations: Object.freeze(['suburbs', 'downtown', 'oldsquare', 'stadium']),
  // Suggested flat per-spawn chance (world tuning; Traffic.js may clamp). Kept
  // small so the gag stays a treat, not a fixture.
  chance: 0.012,
});

// ---------------------------------------------------------------------------
// LOCATION_THEMES — the single source of truth. COMPLETE for all 4 keys.
// ---------------------------------------------------------------------------
export const LOCATION_THEMES = Object.freeze({
  // ======================== SUBURBS ======================================
  // Sleepy driveway. Pastel gabled houses, picket fences, leafy oaks. Sparse,
  // LOW skyline. Almost no celebrities; gentle slow traffic with a school bus.
  suburbs: Object.freeze({
    ground:   Object.freeze({ color: 0x9BD15B }),                 // lush mown lawn
    road:     Object.freeze({ color: 0x5A5550, lineColor: 0xF2E27A, curbColor: 0xCFC8B6 }),
    sidewalk: Object.freeze({ color: 0xE2DBC8 }),                 // pale poured concrete
    buildings: Object.freeze({
      // pastel cottage tints — soft mint/peach/butter/rose/sky/lavender
      palette: Object.freeze([0xCFE8C2, 0xF4D6C0, 0xF7EBC2, 0xF2C9C9, 0xCBDDEC, 0xDED0E8]),
      count: 9,                                                   // sparse
      height: Object.freeze({ min: 3.5, max: 6.5 }),             // LOW houses
      width:  Object.freeze({ min: 5.0, max: 7.5 }),
      depth:  Object.freeze({ min: 5.0, max: 7.0 }),
      spanX: 58,
    }),
    props: Object.freeze({
      // base props + picket fence runs, a friendly mailbox, a garden sprinkler
      loadout: Object.freeze(['lamp', 'bench', 'tree', 'trash', 'picketFence', 'mailbox', 'sprinkler']),
    }),
    landmarks: Object.freeze(['giantMailbox', 'sprinklerRainbow', 'tireSwingOak']),
    skyTint: Object.freeze({ top: 0x9FD0F2, bottom: 0xFFF6D8, fog: 0xEAF3DA, strength: 0.10 }),
    traffic: Object.freeze({
      regular: Object.freeze(['sedan', 'hatchback', 'van', 'bus']),
      regularWeights: Object.freeze([0.34, 0.30, 0.24, 0.12]),   // minivans common, bus rare
      celebs: Object.freeze(['iceCreamTruck', 'movingVan', 'soapboxRacer']),
      celebLabels: Object.freeze({
        iceCreamTruck: "The ice-cream truck! Quick, the kids!",
        movingVan:     "An over-stuffed moving van wobbles past.",
        soapboxRacer:  "A homemade soapbox racer coasts downhill!",
      }),
      celebSoundKey: Object.freeze({
        iceCreamTruck: 'iceCreamJingle',
        movingVan:     'cargoRattle',
        soapboxRacer:  'soapboxWhoosh',
      }),
      // soft neighborly car colors (creams, sage, sky, dusty red)
      bodyColors: Object.freeze([0xD9E3EC, 0xC7D9C2, 0xE6D7B8, 0xCBB9A8, 0xB9C9D6, 0xD6A0A0]),
      busBody: 0xF4C430,                                          // classic school-bus yellow
      celebChance: 0.015,                                         // LOW — quiet street
      busChance: 0.16,
      cadence: Object.freeze({ min: 2.8, max: 5.6 }),            // unhurried
    }),
    pedWear: Object.freeze([0x88B04B, 0xD98880, 0x6FA8DC, 0xE6C35C, 0xB39DDB, 0xE08E79]),
    pedSkin: Object.freeze([0xF1C27D, 0xE0AC69, 0xC68642, 0x8D5524, 0xFFDBAC]),
    welcomeToast: "Welcome to the Suburbs — sleepy streets, patient neighbours, zero rent.",
  }),

  // ======================== DOWNTOWN =====================================
  // Lunch-crowd business district. Cool blue-grey glass towers, TALL + DENSE
  // skyline, crosswalk + news-stand, fewer trees. Taxis & delivery vans.
  downtown: Object.freeze({
    ground:   Object.freeze({ color: 0x7E8A6E }),                 // tired city green strip
    road:     Object.freeze({ color: 0x3F4347, lineColor: 0xF7D94A, curbColor: 0xB6B9BD }),
    sidewalk: Object.freeze({ color: 0xC8CACE }),                 // cool grey pavers
    buildings: Object.freeze({
      // cool blue-grey glass + steel tints
      palette: Object.freeze([0x8FA6C0, 0xA9B7C9, 0x7E93A8, 0xB7C4D2, 0x6F8295, 0x9FB0BE]),
      count: 18,                                                  // DENSE
      height: Object.freeze({ min: 12.0, max: 26.0 }),           // TALL towers
      width:  Object.freeze({ min: 3.5, max: 6.0 }),             // slim footprints
      depth:  Object.freeze({ min: 3.5, max: 5.5 }),
      spanX: 70,
    }),
    props: Object.freeze({
      loadout: Object.freeze(['lamp', 'bench', 'trash', 'newsstand', 'crosswalk', 'hydrant']),
    }),
    landmarks: Object.freeze(['clockTower', 'fountainPlaza', 'tooTallSkyscraper']),
    skyTint: Object.freeze({ top: 0x6FA0D6, bottom: 0xE8EEF2, fog: 0xCBD4DB, strength: 0.14 }),
    traffic: Object.freeze({
      regular: Object.freeze(['sedan', 'van', 'bus', 'hatchback']),
      regularWeights: Object.freeze([0.42, 0.28, 0.18, 0.12]),   // taxis/sedans + delivery vans dominate
      celebs: Object.freeze(['stretchLimo', 'hotDogTruck', 'cyberWedge', 'pizzaRocket']),
      celebLabels: Object.freeze({
        stretchLimo: "A stretch limo glides by — someone's important!",
        hotDogTruck: "A hot-dog food truck rolls in for the lunch rush.",
        cyberWedge:  "Whoa — a shiny angular cyber-truck!",
        pizzaRocket: "Is that the Pizza Planet truck?!",
      }),
      celebSoundKey: Object.freeze({
        stretchLimo: 'limoGlide',
        hotDogTruck: 'foodTruckChime',
        cyberWedge:  'cyberWhirr',
        pizzaRocket: 'celebChime',
      }),
      // taxi yellow + corporate black/charcoal/navy + a couple of fleet colors
      bodyColors: Object.freeze([0xF6C026, 0x2C2F33, 0x3B4A5A, 0x5A6B7A, 0xC0392B, 0x7F8C8D]),
      busBody: 0x2E6DA4,                                          // blue city transit
      celebChance: 0.04,                                          // MID
      busChance: 0.14,
      cadence: Object.freeze({ min: 1.7, max: 3.6 }),            // brisk, busy
    }),
    pedWear: Object.freeze([0x2C3E50, 0x34495E, 0x7F8C8D, 0x95A5A6, 0xC0392B, 0x16A085]),
    pedSkin: Object.freeze([0xF1C27D, 0xE0AC69, 0xC68642, 0x8D5524, 0xFFDBAC]),
    welcomeToast: "Downtown! Hungry office crowds who pay well — but they will NOT wait.",
  }),

  // ======================== OLD SQUARE ===================================
  // Tourist plaza / market. Warm terracotta + cream, cobblestone tint, SHORT
  // ornate arched buildings, market stalls, cafe umbrellas, string lights.
  oldsquare: Object.freeze({
    ground:   Object.freeze({ color: 0xB9A07A }),                 // dusty packed-earth plaza
    road:     Object.freeze({ color: 0x8C7B66, lineColor: 0xCBB68A, curbColor: 0xA89878 }),  // cobblestone-warm
    sidewalk: Object.freeze({ color: 0xD8C39A }),                 // worn flagstone
    buildings: Object.freeze({
      // warm terracotta / cream / ochre / faded-rose old-town tints
      palette: Object.freeze([0xD98E5A, 0xE8C39E, 0xC97A4A, 0xE2CFA6, 0xCF9E78, 0xD6A0A0]),
      count: 13,
      height: Object.freeze({ min: 6.0, max: 11.0 }),            // SHORT + ornate
      width:  Object.freeze({ min: 6.5, max: 9.5 }),             // wide townhouses
      depth:  Object.freeze({ min: 6.0, max: 8.0 }),
      spanX: 64,
    }),
    props: Object.freeze({
      loadout: Object.freeze(['lamp', 'bench', 'tree', 'trash', 'marketStall', 'cafeUmbrella', 'stringLights']),
    }),
    landmarks: Object.freeze(['stoneFountain', 'bellTower', 'carousel', 'statuePlinth']),
    skyTint: Object.freeze({ top: 0x7FB0DC, bottom: 0xFCE9C0, fog: 0xEAD6AE, strength: 0.16 }),
    traffic: Object.freeze({
      regular: Object.freeze(['hatchback', 'sedan', 'bus', 'pickup']),
      regularWeights: Object.freeze([0.40, 0.30, 0.18, 0.12]),   // small vintage cars + tour bus
      celebs: Object.freeze(['horseCarriage', 'vintageRoadster', 'tinyClownCar']),
      celebLabels: Object.freeze({
        horseCarriage:   "A horse-drawn carriage clip-clops across the square.",
        vintageRoadster: "A gleaming vintage roadster purrs past — fancy!",
        tinyClownCar:    "A tiny clown car putters by. How do they all fit?",
      }),
      celebSoundKey: Object.freeze({
        horseCarriage:   'carriageClop',
        vintageRoadster: 'vintagePurr',
        tinyClownCar:    'clownHorn',
      }),
      // warm muted heritage colors — cream, olive, burgundy, teal, mustard
      bodyColors: Object.freeze([0xE6D7B8, 0x8A8B5A, 0x9C4A4A, 0x3E8989, 0xD9A441, 0xB0826A]),
      busBody: 0xC0563A,                                          // terracotta-red tour bus
      celebChance: 0.05,
      busChance: 0.15,
      cadence: Object.freeze({ min: 3.4, max: 6.4 }),            // SLOW, strolling pace
    }),
    pedWear: Object.freeze([0xE07A5F, 0xF2CC8F, 0x81B29A, 0xE8C39E, 0xCB997E, 0x6D597A]),
    pedSkin: Object.freeze([0xF1C27D, 0xE0AC69, 0xC68642, 0x8D5524, 0xFFDBAC]),
    welcomeToast: "The Old Square — strolling tourists, market crowds, and easygoing money.",
  }),

  // ======================== STADIUM ======================================
  // Game-day peak. Bold saturated TEAM colors, giant tiered stadium-bowl
  // backdrop + floodlight pylons + jumbotron, banners, tailgate grills.
  // Dense fast cars, team shuttles, tailgate pickups, RVs, police escort.
  stadium: Object.freeze({
    ground:   Object.freeze({ color: 0x4F7A3A }),                 // saturated turf green
    road:     Object.freeze({ color: 0x35383C, lineColor: 0xFFE14D, curbColor: 0xC8412E }),  // team-red painted curb
    sidewalk: Object.freeze({ color: 0xB9BEC4 }),                 // grey concourse
    buildings: Object.freeze({
      // bold team-color blocks — royal blue / red / gold / green / purple / orange
      palette: Object.freeze([0x1F4FB0, 0xC8392E, 0xF2B705, 0x2E8B57, 0x6A2C8F, 0xE2711D]),
      count: 11,                                                  // a few concourse blocks behind the bowl
      height: Object.freeze({ min: 8.0, max: 16.0 }),
      width:  Object.freeze({ min: 7.0, max: 11.0 }),            // chunky stands
      depth:  Object.freeze({ min: 6.5, max: 9.0 }),
      spanX: 72,
    }),
    props: Object.freeze({
      loadout: Object.freeze(['lamp', 'trash', 'banner', 'tailgateGrill', 'floodlight', 'jumbotron']),
    }),
    landmarks: Object.freeze(['stadiumBowl', 'floodlightPylons', 'mascotArch']),
    skyTint: Object.freeze({ top: 0x4F9BE0, bottom: 0xFFEFC0, fog: 0xDCE2D0, strength: 0.12 }),
    traffic: Object.freeze({
      regular: Object.freeze(['sedan', 'pickup', 'bus', 'van', 'hatchback']),
      regularWeights: Object.freeze([0.28, 0.26, 0.22, 0.14, 0.10]),  // tailgate pickups + team shuttles common
      celebs: Object.freeze(['zamboniResurfacer', 'mascotMobile', 'blimpFlatbed', 'monster']),
      celebLabels: Object.freeze({
        zamboniResurfacer: "An ice resurfacer trundles by — wrong sport?",
        mascotMobile:      "The team mascot-mobile cruises the lot!",
        blimpFlatbed:      "A blimp on a flatbed? Only at the big game.",
        monster:           "A monster truck rumbles by!",
      }),
      celebSoundKey: Object.freeze({
        zamboniResurfacer: 'zamboniHum',
        mascotMobile:      'mascotFanfare',
        blimpFlatbed:      'blimpDrone',
        monster:           'engineRev',
      }),
      // saturated team colors + a police-escort black-and-white feel
      bodyColors: Object.freeze([0x1F4FB0, 0xC8392E, 0xF2B705, 0x2E8B57, 0x222629, 0xECECEC]),
      busBody: 0x1F4FB0,                                          // royal-blue team shuttle
      celebChance: 0.07,                                          // HIGH — game-day spectacle
      busChance: 0.20,                                            // lots of shuttles
      cadence: Object.freeze({ min: 1.3, max: 3.0 }),            // FAST, dense
    }),
    pedWear: Object.freeze([0x1F4FB0, 0xC8392E, 0xF2B705, 0x2E8B57, 0xECECEC, 0x6A2C8F]),
    pedSkin: Object.freeze([0xF1C27D, 0xE0AC69, 0xC68642, 0x8D5524, 0xFFDBAC]),
    welcomeToast: "STADIUM! The biggest, thirstiest, most impatient crowd in town. Game on.",
  }),
});

export default LOCATION_THEMES;
