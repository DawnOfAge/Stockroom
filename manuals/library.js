/* ================================================================
   Tool manuals: the manufacturer's operator's manual for each tool
   model, kept as a PDF in this folder. A tool gets its manual by brand
   and name (see "rules"); staff can pick a different one on the tool
   (Edit tool > Manual). Manuals are for the current version of each
   model; an older tool of the same model may differ in small details.
   Big multi-language Hilti books are cut to their English and French
   pages; the heaviest Milwaukee manuals are stored as page images.
   ================================================================ */
export const TOOL_MANUALS = [
  // Milwaukee (documents.milwaukeetool.com)
  { id: "mw-hammerdrill", maker: "Milwaukee", title: "M18 FUEL 1/2\" Hammer Drill / Drill Driver (2904-20, 2903-20)", file: "mw-hammerdrill.pdf", pages: 11, langs: "EN · FR · ES" },
  { id: "mw-impact", maker: "Milwaukee", title: "M18 FUEL 1/4\" Hex Impact Driver (2953-20)", file: "mw-impact.pdf", pages: 16, langs: "EN · FR · ES" },
  { id: "mw-sawzall", maker: "Milwaukee", title: "M18 FUEL SAWZALL Reciprocating Saw (2821-20)", file: "mw-sawzall.pdf", pages: 16, langs: "EN · FR · ES" },
  { id: "mw-circsaw", maker: "Milwaukee", title: "M18 FUEL 7-1/4\" Circular Saw (2732-20)", file: "mw-circsaw.pdf", pages: 24, langs: "EN · FR · ES" },
  { id: "mw-grinder", maker: "Milwaukee", title: "M18 FUEL 4-1/2\" / 5\" Grinder (2880-20, 2881-20)", file: "mw-grinder.pdf", pages: 28, langs: "EN · FR · ES" },
  { id: "mw-flashlight", maker: "Milwaukee", title: "M18 Work Light / Flashlight (2735-20)", file: "mw-flashlight.pdf", pages: 12, langs: "EN · FR · ES" },
  { id: "mw-greasegun", maker: "Milwaukee", title: "M18 Cordless 2-Speed Grease Gun (2646-20)", file: "mw-greasegun.pdf", pages: 9, langs: "EN · FR · ES" },
  { id: "mw-jigsaw", maker: "Milwaukee", title: "M18 FUEL D-Handle Jig Saw (2737-20)", file: "mw-jigsaw.pdf", pages: 20, langs: "EN · FR · ES" },
  { id: "mw-framingnailer", maker: "Milwaukee", title: "M18 FUEL 21° Framing Nailer (2744-20)", file: "mw-framingnailer.pdf", pages: 20, langs: "EN · FR · ES" },
  { id: "mw-bandsaw", maker: "Milwaukee", title: "M18 FUEL Compact Band Saw (2829-20)", file: "mw-bandsaw.pdf", pages: 16, langs: "EN · FR · ES" },
  { id: "mw-sdsmax", maker: "Milwaukee", title: "M18 FUEL 1-9/16\" SDS Max Rotary Hammer (2717-20)", file: "mw-sdsmax.pdf", pages: 20, langs: "EN · FR · ES" },
  { id: "mw-sdsplus", maker: "Milwaukee", title: "M18 FUEL 1\" SDS Plus Rotary Hammer (2912-20)", file: "mw-sdsplus.pdf", pages: 20, langs: "EN · FR · ES" },
  { id: "mw-battery", maker: "Milwaukee", title: "M18 REDLITHIUM Battery Packs: safety instructions", file: "mw-battery.pdf", pages: 2, langs: "EN · FR · ES" },
  { id: "mw-charger", maker: "Milwaukee", title: "M18 & M12 Multi-Voltage Charger (48-59-1812)", file: "mw-charger.pdf", pages: 16, langs: "EN · FR · ES" },
  { id: "mw-laser", maker: "Milwaukee", title: "M12 360° 3-Plane Laser (3632)", file: "mw-laser.pdf", pages: 20, langs: "EN · FR · ES" },
  // Hilti (productdata.hilti.com)
  { id: "hi-te60", maker: "Hilti", title: "TE 60-22 Cordless Rotary Hammer", file: "hi-te60.pdf", pages: 52, langs: "EN · FR · ES · PT" },
  { id: "hi-bx3", maker: "Hilti", title: "BX 3-22 / BX 3-L-22 / BX 3-ME-22 Cordless Nailer", file: "hi-bx3.pdf", pages: 88, langs: "EN · FR · ES · PT" },
  { id: "hi-gx3", maker: "Hilti", title: "GX 3 / GX 3-ME Gas Nailer", file: "hi-gx3.pdf", pages: 48, langs: "EN · FR" },
  { id: "hi-te2000", maker: "Hilti", title: "TE 2000-AVR Electric Breaker", file: "hi-te2000.pdf", pages: 52, langs: "EN · FR · ES · PT" },
  { id: "hi-te3000", maker: "Hilti", title: "TE 3000-AVR Electric Breaker", file: "hi-te3000.pdf", pages: 81, langs: "EN · FR" },
  { id: "hi-te1000", maker: "Hilti", title: "TE 1000-AVR Demolition Hammer", file: "hi-te1000.pdf", pages: 41, langs: "EN · FR" },
  { id: "hi-dsh600", maker: "Hilti", title: "DSH 600-X Gas Cut-off Saw (Quickcut)", file: "hi-dsh600.pdf", pages: 76, langs: "EN · FR · ES" },
  { id: "hi-dx2", maker: "Hilti", title: "DX 2 Powder-actuated Tool", file: "hi-dx2.pdf", pages: 22, langs: "EN · ES · FR" },
  { id: "hi-grinder", maker: "Hilti", title: "AG 4-22 Cordless Angle Grinder", file: "hi-grinder.pdf", pages: 216, langs: "EN · FR" },
  { id: "hi-impact", maker: "Hilti", title: "SIW 6AT-22 Impact Wrench", file: "hi-impact.pdf", pages: 56, langs: "EN · FR · ES · PT" },
  { id: "hi-battery", maker: "Hilti", title: "Hilti Li-Ion Batteries (B 22)", file: "hi-battery.pdf", pages: 33, langs: "EN · FR" },
  { id: "hi-charger", maker: "Hilti", title: "C 4/36-90 / C 4/36-350 Chargers", file: "hi-charger.pdf", pages: 32, langs: "EN · FR · ES · PT" },
];

// Which manual a tool gets: by brand, then the first name pattern that matches.
export const MANUAL_RULES = {
  milwaukee: [[/angled? drill/, null], [/battery/, "mw-battery"], [/charger/, "mw-charger"], [/hammer drill|\bdrill$/, "mw-hammerdrill"], [/impact drill|impact driver/, "mw-impact"],
    [/sawzall/, "mw-sawzall"], [/skil+saw|circular saw/, "mw-circsaw"], [/grinder/, "mw-grinder"], [/flashlight|work light/, "mw-flashlight"], [/grease gun/, "mw-greasegun"],
    [/jigsaw|jig saw/, "mw-jigsaw"], [/framing nailer/, "mw-framingnailer"], [/ba?nd? ?saw/, "mw-bandsaw"], [/te-?60|\(te60\)|sds max/, "mw-sdsmax"], [/te-?16|small sds drill|sds plus/, "mw-sdsplus"], [/laser/, "mw-laser"]],
  hilti: [[/te-?60/, "hi-te60"], [/bx-?3/, "hi-bx3"], [/gx-?3/, "hi-gx3"], [/te-?2000/, "hi-te2000"], [/te-?3000/, "hi-te3000"], [/te-?1000/, "hi-te1000"], [/dsh ?600/, "hi-dsh600"],
    [/dx ?2\b|dx2/, "hi-dx2"], [/grinder/, "hi-grinder"], [/impact drill|impact wrench/, "hi-impact"], [/charger/, "hi-charger"], [/battery/, "hi-battery"]],
};
