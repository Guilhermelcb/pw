# Japan OOB scenario draft — December 8, 1941

This is an importable source-derived scenario, separate from the fictional sandboxes and concurrent editor development. It represents all 781 populated source rows below the headers from [IJA REAL](https://docs.google.com/spreadsheets/d/1XtWfBb2EPRfx5nuYVWT9hGCUleK3ur4CdHkN3_X_MIE/edit#gid=922527601) and [IJAAS](https://docs.google.com/spreadsheets/d/1XtWfBb2EPRfx5nuYVWT9hGCUleK3ur4CdHkN3_X_MIE/edit#gid=1768168502). The source snapshot reports a last-modified timestamp of December 4, 2026, 04:36:04 UTC. The project owner selected December 8, 1941 as the scenario date.

The older IJA tab marked “DO NOT USE,” reinforcements, and the three template tabs are excluded. Historical accuracy is not independently established by importing this workbook.

## Open it

Open `/japan1941` on the site, or open **Scenario files** in the editor and choose **Japan 1941**. The editor saves one local instance and reopens it on subsequent selections. Alternatively, choose **Import**, select [the complete scenario](japan-1941-12-08.scenario.json), then choose **Import** in the preview to create a separate copy. The file uses the existing portable schema version 7 with empty aviation mission state; no new migration or database schema change is needed.

For an existing scenario, use **Military → Import military data** with [the military records](japan-1941-12-08.military.json). This imports the OOB without replacing geography or changing the existing scenario date. Review the preview and duplicate strategy before confirming. Stable record IDs and source IDs support repeat imports. To add just the Navy to an existing Japan save, use [the Navy-only military import](japan-1941-12-08.navy.json). It includes the shared faction and equipment templates so references resolve in the import preview.

For movement, air and resource testing, use the [playable test copy](PLAYABLE.md), which adds provisional gameplay values, roads, railways and rivers.

## Army and Army aviation coverage

| Record group | Count | Treatment |
| --- | ---: | --- |
| Source rows, excluding headers | 781 | Every row retained in `additional.sourceRows` |
| Factions | 1 | Shared across both tabs |
| Organizational commands | 58 | Shared command occurrences merged by parent and name |
| Ground units and formations | 618 | 618 placed |
| Air units | 90 | 90 hosted at placed bases |
| Aircraft types | 22 | Case variants merged; unspecified models and variants kept distinct |
| Equipment categories | 4 | Artillery, vehicles, transport animals, armored vehicles |
| Airbases | 39 | 39 placed installations |

The Army and Army aviation contribution contains 832 military records: 58 organizational commands, 618 ground records, 90 air records, 39 installations, one faction and 26 templates. Duplicate source occurrences are retained on their canonical records.

## Location rules

Blank locations inherit the nearest ancestor's named deployment, as instructed by the project owner. This applies even while that place still awaits geocoding. A ground child with no explicit location follows a positioned ground parent using a small physical offset (250 meters times the square root of its sibling number). Units that inherit a command’s city receive a small representative geographic offset from that city anchor because commands have no persisted position.

Owner-supplied mappings resolve **Tungan → Mishan**, **Yeho → Chengde**, and **Keinei → Jingyu**. **Near Hong Kong** uses an approximate regional point north of Hong Kong at 114.183064° E, 22.6° N. **Thai Border** uses a Natural Earth boundary vertex near Poipet at 102.54235° E, 13.669709° N on the Cambodia–Thailand boundary. These five mappings place 69 additional ground records, including descendants inheriting their locations. Original sheet spellings and the owner instructions remain in provenance.

An explicit geographical location takes precedence over inheritance. Assignment annotations such as “On Loan” and “1 btn with Sakaguchi” retain their original text and inherit a parent location. Resolved provinces and railway corridors use explicitly labeled representative anchors; the corridor midpoint is calculated with the domain geodesic functions. The source phrase **At Sea** means the **Gulf of Thailand**, per the owner's instruction. Both its explicit occurrences and their descendants use the [Marine Regions reference point for the Thai part of the Gulf of Thailand](https://marineregions.org/gazetteer.php?id=25445&p=details). This modern regional reference point is not an asserted 1941 convoy position or a statement about historical maritime boundaries.

City points come from [Natural Earth populated places](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/) and [GeoNames](https://www.geonames.org/). GeoNames attribution: data licensed under CC BY 4.0. Selected records, identifiers, coordinate sources and historical-name interpretations are in [the location mapping](source/locations.json). Most coordinates are approximate town, province or corridor references. Individual airbases identify whether their site coordinate is verified or approximate. The homonym “China,” a Japanese town in GeoNames, is explicitly excluded because the OOB entry refers to the country.

The final owner-supplied placements resolve the remaining 13 units: **33rd Division and its five subunits → Shanghai**, **Holomoching → Sunwu County, Heilongjiang**, **Kongetsu → Fukuoka**, **Kurile islands → Shumshu**, **Taiwan → Taipei**, and **Teng-shan-tzu → Hai-lang**. Sunwu uses its county-seat reference. Shumshu uses an island reference point at 156.35° E, 50.75° N; the [island dataset](https://geodoi.ac.cn/weben/geodoi.aspx?Id=923) identifies it as the northeasternmost Kuril island. These owner placements are scenario decisions, with original names and previous research notes retained; they do not independently establish historical name equivalence or a precise garrison footprint.

All **618 Army ground units and 90 Army air units** have positions. The [unresolved-location report](UNRESOLVED_LOCATIONS.md) lists units still awaiting placement.

Military symbols are drawn at their scenario positions. Coincident counter badges show how many displayed records share the point. Click a counter to open the inspector list, select a record directly, or click the map point repeatedly to cycle. Show individual detail in the Military layers panel to see units collapsed at the current zoom. See the [acceptance review](ACCEPTANCE.md) for the position correction workflow and placement evidence.

## Modern place names and airbase hosts

The [place-name crosswalk](PLACE_NAMES.md) preserves the original spellings, modern equivalents, confidence and evidence for 45 researched names. The selected [GeoNames records](source/geonames-selected.json) provide reproducible gazetteer evidence and include alternate spellings. Clear matches include Nencheng → Nenjiang, Tungning → Dongning, Chiatung → Jiadong, Chauchou → Chaozhou and Ominato → Mutsu. Probable interpretations such as Kakogama → Kakogawa, Wenchung → Wenchun and Kun-chung-lin → Gongzhuling remain labeled as interpretations. Province and railway names are modernized without claiming a precise garrison location.

The owner instructed that aviation units imply an airbase. The converter creates **39 shared base installations** from aviation-unit and aviation-command locations. All **90 air units use hosted positions**, so changing their base position carries the units. Kongetsu uses the Fukuoka base; Taiwan transport units use the Taipei base; Teng-shan-tzu shares Hai-lang’s base. Command records also retain their base ID. Source administrative and operational assignments remain independent of hosting.

The [airbase inventory](AIRBASES.md) distinguishes **documented historical existence** from **inferred presence**, and **verified site coordinates** from town or regional reference points. The base data is in [source/airbases.json](source/airbases.json). Gifu/Kagamigahara, Chofu and Gongzhuling have published historical-site coordinates. Other fields retain the precision stated in their evidence, rather than borrowing the footprint of a postwar airport. For example, the Duong Dong reference is not the modern Phu Quoc International Airport. Bailuoji/Hakuraki is a documented historical field with provisional site coordinates; its Pee Luo Ji alias is also provisional.

Aliases sharing a supported base identity are merged, such as Heito/Pingtung and Konpong Trach/Kampong Trach. No runway lengths, capacities, inventories or aircraft performance are invented. Eight hosted training/photographic records have unknown present-aircraft counts and produce expected capacity-review warnings. Owner-supplied city placements retain city or regional coordinate precision; no exact historical runway footprint is asserted.

## Strength and source discrepancies

Known direct ground-unit personnel sums to **1,336,177**, matching GHQ's reported figure. Eighteen direct rows have unknown personnel, so this agreement does not establish complete coverage. Parent strength reports use Aggregate basis and are kept separate from direct child contributions. `OG Strength` is preserved as a source baseline; it is not assumed to mean authorized establishment.

Aircraft-type compositions sum to **1,509**, whereas GHQ reports **1,322**, a difference of **187**. The file preserves both. Eight air rows have no aircraft-type composition. Source counts are represented as present aircraft, with operational, damaged and authorized quantities left unknown. Aircraft template research covers model identification and roles, with provisional period estimates where the variant is identifiable. Commands retain their reported aircraft subtotals as source evidence rather than becoming additional aircraft-bearing units.

The [machine-readable review](review.json) identifies 30 disagreements between equipment category totals and confidently parsed textual breakdowns. For example, IJA REAL row 5 reports 234 vehicles while its listed types sum to 235; row 13 reports 12 artillery pieces while the breakdown sums to 10. The reported category total is used in native equipment composition, and the complete textual breakdown is preserved on the source row. Typed breakdowns are not added again, which would double-count equipment.

IJAAS row 7 includes `x9` in a category count cell. The converter leaves that reported quantity unresolved while retaining its valid 18-aircraft type composition. Zero and blank remain distinct everywhere.

## Organization and attachments

The hierarchy follows the observed row-color palette and source order, not an independent historical reconstruction. Original colors and row numbers are retained. Template codes such as A1, W, BS and SA are preserved as classifications; they are not expanded into invented template strengths. Commanders and source annotations remain on source rows and unit notes. The schema's default Available status is an editor default, not a source-verified readiness assessment.

The detailed 144th Regiment occurrence under South Seas Detachment and the empty ON LOAN reference under 55th Division become one unit. Its administrative parent is 55th Division and its operational parent is South Seas Detachment. Both source rows remain attached to it. The 124th Regiment's Kawaguchi loan destination is unresolved and explicitly flagged. Notes assigning the 24th Sentai to 14th Army and the 45th Light Sentai to 23rd Army become operational links while their source administrative parents remain intact.

## Navy import

The [Navy workbook](https://docs.google.com/spreadsheets/d/1aFQZmgA02aH1cV_fWeu6nuwrRtyCcu2NG5UmGski5_4/edit) is captured in [one snapshot](source/ijn.json). The converter reads the detailed fleet and submarine rosters, named ships and classes from the inventory, naval landing forces and garrisons, and the Home Islands and 11th Air Fleet group tables. Aggregate inventory figures, alternate tables, and ship aircraft annotations remain available in the capture. Navy fuel capacity is used where a named vessel has an unambiguous fuel and range entry. The source does not establish current fuel inventory.

The owner set five [fleet locations](source/ijn-fleets.json). HQ Force starts in Tokyo Harbour, Kidō Butai northwest of Hawaii, 1st Fleet south of Taiwan, 2nd Fleet south of Saigon, and 3rd Fleet in Truk Atoll. These are representative scenario anchors. Ships with no separate deployment follow their placed formation. Ship occurrences that disagree about the parent are listed in [the review](review.json). Named ports are reference points. For a numbered nautical-mile bearing, the converter projects from the named place and uses the midpoint for a distance range. The revised 11th Air Fleet tab assigns groups by deployment column, using representative airbase anchors for Formosa, Saigon, Palau, Truk, and the Marshall Islands. The four 11th Air Fleet transports share the Formosa airbase. Kunikawa Maru joins 1st Fleet, and the other ships with no fleet assignment join Home HQ. Remaining broad Navy locations use representative points documented in the source location file.

## China import

The [NRA roster](https://docs.google.com/spreadsheets/d/1BpTRkBscW0cd5wzqBZZxMb7QNEFiehSx7SBaeIopM-4/edit#gid=0) adds the Republic of China as its own faction. The rebuild retains all 271 named source rows and places 219 ground units. The main headquarters uses Chongqing at the project owner’s direction, which supplies the start location for 19 subordinate units. Three owner-requested estimates complete the roster: 51st Army near Mengyin, 89th Army near Xinghua, and 69th Army near Daming. Shantung–Kiangsu refers to modern Shandong and Jiangsu. Hopei–Chahar refers to modern Hebei and former Chahar, whose territory was divided after the war. See the [Library of Congress place-name crosswalk](https://www.loc.gov/catdir/pinyin/class6.html) and the [historical review of Chahar’s division](https://www.cia.gov/readingroom/docs/CIA-RDP79-01005A000200020004-8.pdf#page=7). The location crosswalk records each estimate as a representative scenario point. Roster colors establish the command hierarchy. Division lists and equipment notes stay attached to their source rows. The Arsenals, Army Templates, and Reinforcements tabs are outside the opening roster.

The [China-only military import](china-1941-12-08.military.json) adds the faction to an existing save through **Military → Import military data**. The [location crosswalk](source/nra-locations.json) records the representative anchor for each named deployment.

## British Commonwealth and Netherlands import

The [Commonwealth and Dutch workbook](https://docs.google.com/spreadsheets/d/1P49KCsj36W0SmRVRMRkbHkqEe8tPSEoG48oPhZ0Vi78/edit) adds two factions to the same opening scenario. The rebuild uses the British Army, British Navy, Commonwealth Air Forces, RNEI, and Dutch Air Forces opening rosters. The workbook snapshot retains the 1942 reinforcements for later review. The Dutch air detachment in Singapore is represented once, using the Dutch roster with RAF operational control.

The Navy workbook gives station assignments. Ships inherit representative harbour or offshore scenario anchors for those stations. Air groups split across sites use one representative base and retain the source notes about the split. The [location crosswalk](source/commonwealth-dutch-locations.json) preserves place-name mappings. Units whose source locations only say Reserve, Border, or Dispersed remain in the placement report.

Use the [Commonwealth and Dutch military import](commonwealth-dutch-1941-12-08.military.json) to add those factions to an existing save through **Military → Import military data**.

## United States import

The [U.S. Armed Forces workbook](https://docs.google.com/spreadsheets/d/1aEgLAyNEQ6_qKkkhNJ2r80fjIi74vQFKk_Tw7BtkoOs/edit) adds the United States to the same scenario. The four source tabs contribute 110 Army and Marine ground units, 43 air units, 25 naval formations, and 205 ship records. The ship roster distinguishes 42 named vessels from 163 unnamed hulls recorded by class or role and count. The latter keep their source count and an ordinal in place of a ship name. Rows marked for 1942 and their subordinate rows, plus the Navy reinforcement columns, remain in the source snapshot and review.

Blank locations inherit the nearest named ancestor. Ground subunits and ships at a common inferred anchor receive small geographic offsets. Land-based aviation uses 15 installations, and the three carrier air groups are hosted aboard Lexington, Saratoga, and Enterprise. For those carriers and identified escorts, the [Naval History and Heritage Command's carrier locations](https://www.history.navy.mil/content/history/nhhc/research/library/online-reading-room/title-list-alphabetically/c/carrier-locations.html) inform regional anchors. Other Navy formations use representative Pacific Fleet or Asiatic Fleet stations where the spreadsheet supplies no deployment. The [U.S. location crosswalk](source/united-states-locations.json) records the anchors and their precision. The [review](review.json) preserves differences between listed aircraft totals and type counts. Lexington's transit aircraft remain in the source cell outside its carrier group count.

Use the [United States military import](united-states-1941-12-08.military.json) through **Military → Import military data** to add the U.S. roster to an existing save. New instances of the built-in scenario include it automatically.

## Rebuild and review

Update `source/locations.json`, `source/airbases.json` and the research evidence when a location or field is resolved, including coordinate precision, then run:

```sh
pnpm oob:japan
```

The rebuild reads the historical Japanese aircraft catalogue and ground mobility profiles alongside the captured source snapshots. The command regenerates the built-in scenario, military imports, review report, place-name crosswalk, airbase inventory and full unresolved-unit lists in Markdown and JSON. It validates all records, reference integrity, source-row coverage and the complete version 7 scenario. It does not read or write IndexedDB, modify the Google Sheet, or change the editor's default scenario.

Domain conversion logic is in `packages/domain/military/oob-sheet.ts`. Unit and browser tests use fictional OOBs. The browser test verifies conversion followed by the existing import, repository save, reload and export workflow. Verify historical deployment interpretations and reconcile the aircraft discrepancy before treating this draft as an authoritative campaign OOB.
