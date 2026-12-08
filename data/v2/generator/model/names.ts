/** Fictional name pools. Nothing here refers to a real company or person. */
import type { Market, PropType } from "./types.ts";

export const COMPANY = "Halvorsen Pike Realty Partners";

export const MARKETS: Market[] = [
  { code: "DAL", city: "Dallas", state: "TX", region: "Southwest", rentIndex: 1.0, capAdj: 0 },
  { code: "HOU", city: "Houston", state: "TX", region: "Southwest", rentIndex: 0.95, capAdj: 0.0025 },
  { code: "FTW", city: "Fort Worth", state: "TX", region: "Southwest", rentIndex: 0.92, capAdj: 0.0025 },
  { code: "AUS", city: "Austin", state: "TX", region: "Southwest", rentIndex: 1.12, capAdj: -0.0025 },
  { code: "PHX", city: "Phoenix", state: "AZ", region: "Southwest", rentIndex: 1.0, capAdj: 0 },
  { code: "DEN", city: "Denver", state: "CO", region: "West", rentIndex: 1.05, capAdj: 0 },
  { code: "SLC", city: "Salt Lake City", state: "UT", region: "West", rentIndex: 0.96, capAdj: 0.0025 },
  { code: "RIV", city: "Riverside", state: "CA", region: "West", rentIndex: 1.35, capAdj: -0.0075 },
  { code: "SEA", city: "Seattle", state: "WA", region: "West", rentIndex: 1.3, capAdj: -0.005 },
  { code: "SAN", city: "San Diego", state: "CA", region: "West", rentIndex: 1.4, capAdj: -0.005 },
  { code: "ATL", city: "Atlanta", state: "GA", region: "Southeast", rentIndex: 0.98, capAdj: 0 },
  { code: "CLT", city: "Charlotte", state: "NC", region: "Southeast", rentIndex: 0.97, capAdj: 0 },
  { code: "RDU", city: "Raleigh", state: "NC", region: "Southeast", rentIndex: 1.02, capAdj: 0 },
  { code: "NSH", city: "Nashville", state: "TN", region: "Southeast", rentIndex: 1.03, capAdj: 0 },
  { code: "TPA", city: "Tampa", state: "FL", region: "Southeast", rentIndex: 1.0, capAdj: 0 },
  { code: "ORL", city: "Orlando", state: "FL", region: "Southeast", rentIndex: 0.97, capAdj: 0.0025 },
  { code: "CMH", city: "Columbus", state: "OH", region: "Midwest", rentIndex: 0.85, capAdj: 0.005 },
  { code: "IND", city: "Indianapolis", state: "IN", region: "Midwest", rentIndex: 0.84, capAdj: 0.005 },
  { code: "CHI", city: "Chicago", state: "IL", region: "Midwest", rentIndex: 1.0, capAdj: 0.005 },
  { code: "KCY", city: "Kansas City", state: "MO", region: "Central", rentIndex: 0.86, capAdj: 0.005 },
  { code: "BOS", city: "Boston", state: "MA", region: "Northeast", rentIndex: 1.45, capAdj: -0.0025 },
];

/** Markets eligible per type (Dallas is reserved for the single story asset). */
export const TYPE_MARKETS: Record<PropType, string[]> = {
  Industrial: ["PHX", "ATL", "FTW", "HOU", "IND", "CMH", "RIV", "KCY", "SLC", "CLT", "DEN", "NSH", "ORL", "CHI", "TPA"],
  Office: ["HOU", "DEN", "CLT", "AUS", "ATL", "NSH", "RDU", "CHI", "SEA", "TPA", "ORL", "PHX", "SAN", "BOS"],
  Retail: ["HOU", "PHX", "TPA", "NSH", "ATL", "ORL", "AUS", "RDU", "CMH", "KCY", "SLC", "DEN", "SAN", "CLT"],
  "Mixed-use": ["NSH", "AUS", "DEN", "ATL", "CLT", "TPA", "SEA", "RDU"],
  "Life Science/Flex": ["BOS", "SAN", "RDU", "AUS", "SEA", "DEN"],
};

export const PLACE = ["Alder Bend", "Amberlin", "Ashcombe", "Basalt Ridge", "Bellhaven", "Birchfield", "Blackmere", "Bluegill", "Bramwell", "Briarstone", "Brookmont", "Calder", "Canopy Ridge", "Carraway", "Cedar Bluff", "Clearfork", "Cobblestone", "Coldbrook", "Coppergate", "Crescent Hollow", "Cypress Bend", "Dovetail", "Driftwood", "Dunhaven", "Eastmark", "Eldergrove", "Elkhorn", "Emberwood", "Fairhollow", "Falconer", "Fernbrook", "Flintridge", "Foxhaven", "Galloway", "Glenmere", "Goldleaf", "Granite Bay", "Greystone", "Hallowell", "Harrowgate", "Hawthorne Ridge", "Heatherfield", "Highmeadow", "Hollis Creek", "Ironbark", "Ivybridge", "Juniper Flats", "Kestrel Point", "Kingsbridge", "Lakemont", "Larkspur", "Laurel Run", "Linden Park", "Longleaf", "Lowell Ridge", "Maple Hollow", "Marrowstone", "Meadowgate", "Millbrook", "Mistral", "Moonridge", "Northbrook", "Oakmere", "Old Mill", "Orchard Crest", "Palisade", "Pinecrest", "Prairie Wind", "Quarry Bend", "Quill Creek", "Ravenwood", "Redfern", "Ridgeline", "Riverbend", "Rookwood", "Rosemere", "Saddlebrook", "Sagewood", "Sandpiper", "Shadowbrook", "Silver Lake", "Skyline", "Southgate", "Sparrow Hill", "Springvale", "Stillwater", "Stonehaven", "Summerset", "Sunfield", "Sycamore", "Tallgrass", "Thornbury", "Timberline", "Trailhead", "Tumbleweed", "Twin Oaks", "Union Mill", "Valley Forge", "Verdant", "Westbrook", "Whisper Creek", "Wildflower", "Willowmere", "Windermere", "Winterhaven", "Woodland Bend", "Yellowpine", "Zephyr Hill", "Arrowhead", "Bannerstone", "Canyon Gate", "Crossroads", "Delta Point", "Ember Ridge", "Frontier", "Harbor Point", "Keystone", "Lantern Hill", "Mesa Verde Park", "Northstar", "Pioneer", "Railway", "Signal Hill", "Tidemark", "Vantage"];

export const TYPE_NOUN: Record<PropType, string[]> = {
  Industrial: ["Logistics Center", "Distribution Center", "Commerce Park", "Industrial Park", "Logistics Park", "Trade Center", "Business Park", "Industrial Center"],
  Office: ["Office Center", "Tower", "Corporate Center", "Plaza", "Office Park", "Place", "Center"],
  Retail: ["Marketplace", "Shopping Center", "Commons", "Village", "Town Center", "Crossing", "Square"],
  "Mixed-use": ["Exchange", "Yards", "Quarter", "District"],
  "Life Science/Flex": ["Life Science Center", "Innovation Campus", "Research Park", "Labs", "Science Center"],
};

export const FIRST = ["Adaeze", "Alistair", "Amara", "Anders", "Annika", "Arlo", "Astrid", "Beatrix", "Benedikt", "Bram", "Calla", "Cassius", "Celeste", "Corin", "Dalia", "Darius", "Delphine", "Desmond", "Eamon", "Elodie", "Emrys", "Esme", "Evander", "Fenna", "Florian", "Freya", "Gideon", "Greta", "Hollis", "Ines", "Isolde", "Jasper", "Joaquin", "Juno", "Kasimir", "Keziah", "Leander", "Linnea", "Lorcan", "Lucinda", "Magnus", "Marisol", "Matthias", "Nadia", "Niamh", "Odessa", "Orin", "Ottilie", "Perrin", "Quentin", "Rosalind", "Rufus", "Saoirse", "Silas", "Solveig", "Tamsin", "Thaddeus", "Ulla", "Valentina", "Wendell", "Xavier", "Yara", "Zeno", "Bettina", "Harlan", "Inez", "Ruben", "Anselm", "Lydia", "Tobias"];
export const LAST = ["Abernethy", "Achterberg", "Ballantyne", "Bexley", "Brightwater", "Calloway", "Castellane", "Corrigan", "Dunleavy", "Ellsworth", "Fairbanks", "Farrow", "Galbraith", "Hallworth", "Hargreave", "Ingersoll", "Iverson", "Jessop", "Kilbride", "Lindqvist", "Lockridge", "Marchetti", "Merriweather", "Northcott", "Oyelaran", "Pemberton", "Quaile", "Radcliffe", "Rosenthal", "Sandoval", "Skovgaard", "Strand", "Szymanski", "Thorsby", "Tremaine", "Underhill", "Vossberg", "Wainwright", "Whitlock", "Yarborough", "Zeller", "Okonkwo", "Delacroix", "Holt", "Mendelsohn", "Ashdown", "Blackwood", "Crestfield", "Draycott", "Everly"];

export const TENANT_PREFIX = ["Bluestem", "Cedarline", "Ironvale", "Larkmoor", "Quillfield", "Redhaven", "Stonebrook", "Thistledown", "Verdane", "Wrenfield", "Ashgrove", "Bramblewick", "Copperleaf", "Driftmere", "Elmsworth", "Fenwright", "Glenhollow", "Hartsell", "Juniperra", "Kestrelton", "Lowmarsh", "Mossbank", "Northvale", "Oakhurst", "Pellridge", "Ravenmoor", "Saltmarsh", "Tidewell", "Umberly", "Valecrest", "Westerly", "Yarrowby", "Zephyrine", "Amberfold", "Birchmont", "Coldwater", "Dunmore", "Emberly", "Foxlane", "Greywell", "Halberd", "Islington", "Jadestone", "Kingsmere", "Lumenor", "Marlowe", "Nettlefield", "Orrisdale", "Pinehollow", "Quarrystone", "Rillmark", "Silverbirch", "Tamberlin", "Upland", "Vintry", "Wexmoor", "Arden", "Brackwater", "Cindermoor", "Dawnfield", "Eastwater", "Fallowmere", "Gildhall", "Hearthstone", "Ironwood", "Kettleby", "Lockhaven", "Millrace", "Norhaven", "Oxbow", "Primrose", "Rookhaven", "Sablewood", "Thornfield", "Underwood", "Vexley", "Whitmore", "Yewbridge", "Alpenglow", "Bellwether", "Cobaltine", "Dusklight", "Evermont", "Firthwood", "Gallowmere", "Hollowell", "Indigo Bay", "Juneberry", "Kinloch", "Lindenhall", "Meridale", "Nightingale", "Overbrook", "Palomar", "Quenby", "Riverstone", "Sundale", "Trelawny", "Vireo", "Winslow", "Altamira", "Brisbane Row", "Corriedale", "Dewpoint", "Edgewater", "Fieldcrest", "Goldcrest", "Harborview", "Inkwell", "Jubilee", "Kindred", "Lodestar", "Mapleton", "Northwind", "Oriel", "Peregrine", "Quayside", "Redwing", "Starling", "Truecourse", "Upperfield", "Valiant", "Wayfarer", "Yorkfield", "Zenith Bay"];

export const TENANT_SUFFIX: Record<"Office" | "Industrial" | "Retail" | "Lab", [string, string][]> = {
  Office: [["Advisors, LLC", "Financial Services"], ["Partners LLP", "Legal"], ["Insurance Services, Inc.", "Insurance"], ["Engineering Group, Inc.", "Engineering"], ["Analytics, LLC", "Technology"], ["Capital Management, LLC", "Financial Services"], ["Consulting Group, LLC", "Consulting"], ["Title & Escrow, LLC", "Real Estate Services"], ["Software, Inc.", "Technology"], ["Wealth Partners, LLC", "Financial Services"], ["Architects, PLLC", "Architecture"], ["Staffing Solutions, Inc.", "Staffing"], ["Health Partners, PLLC", "Healthcare"], ["Energy Services, LLC", "Energy"], ["Media Group, Inc.", "Media"], ["Law Group, P.C.", "Legal"]],
  Industrial: [["Logistics, LLC", "Logistics"], ["Supply Co.", "Wholesale"], ["Fulfillment, Inc.", "E-commerce"], ["Packaging Corp.", "Manufacturing"], ["Freight Systems, LLC", "Logistics"], ["Building Products, Inc.", "Building Materials"], ["Cold Storage, LLC", "Food Distribution"], ["Distribution, Inc.", "Wholesale"], ["Components, LLC", "Manufacturing"], ["Auto Parts, Inc.", "Automotive"], ["Furniture Co.", "Home Goods"], ["Beverage Distributors, LLC", "Food & Beverage"]],
  Retail: [["Coffee Roasters, LLC", "Restaurant"], ["Nail Studio, LLC", "Personal Services"], ["Mattress Co.", "Retail"], ["Wireless, Inc.", "Retail"], ["Taqueria, LLC", "Restaurant"], ["Dental Group, PLLC", "Healthcare"], ["Cleaners, LLC", "Personal Services"], ["Pet Supply, Inc.", "Retail"], ["Burger Co., LLC", "Restaurant"], ["Yoga Studio, LLC", "Fitness"], ["Optical, Inc.", "Healthcare"], ["Tea House, LLC", "Restaurant"], ["Bank & Trust", "Banking"], ["Urgent Care, PLLC", "Healthcare"], ["Books & Games, LLC", "Retail"], ["Barbershop, LLC", "Personal Services"], ["Grocers, Inc.", "Grocery"], ["Fitness Club, LLC", "Fitness"], ["Home Goods, Inc.", "Retail"], ["Pharmacy, Inc.", "Pharmacy"]],
  Lab: [["Therapeutics, Inc.", "Biotech"], ["Biosciences, LLC", "Biotech"], ["Diagnostics, Inc.", "Medtech"], ["Genomics, Inc.", "Biotech"], ["Robotics, LLC", "Technology"], ["Materials Science, Inc.", "Advanced Manufacturing"], ["Labs, LLC", "Biotech"]],
};

export const LENDER_NAMES: [string, "bank" | "life company" | "debt fund" | "CMBS"][] = [
  ["Harborline National Bank", "bank"], ["Cobalt Mutual Life", "life company"], ["Granite Peak Bank", "bank"], ["Sundial Capital Credit", "debt fund"],
  ["Cumberland Trust Bank", "bank"], ["Gulfline Bank", "bank"], ["Prairie State Life Insurance Co.", "life company"], ["Keystone Ridge Bank", "bank"],
  ["Bellmont Federal Savings", "bank"], ["Northgate Debt Partners", "debt fund"], ["Silverfern Real Estate Credit", "debt fund"], ["Ashby Commercial Mortgage Trust 2019-C4", "CMBS"],
  ["Copperline Insurance Co.", "life company"], ["Meadowlark Bank", "bank"], ["Bluewater Capital Lending", "debt fund"], ["Tamarack Credit Fund", "debt fund"],
  ["Westhaven Life Insurance", "life company"], ["Ironbridge Bank", "bank"],
];

export const VENDOR_WORDS = ["Allbright", "Stoneway", "TrueNorth", "Redcliff", "SparkleLine", "Clearwell", "Brightmop", "Greenmantle", "Fernhill", "Sagebrush", "Watchtower", "Ironclad", "Northgate Guard", "Ledgerly", "Parcelpoint", "Quillmark", "Brightsign", "Plazalink", "Keelstone", "Marrow Ridge", "Lonepine", "Prairie Grid", "Sunvale", "Copperfield", "Lariat", "Summitline", "Piedmont Crest", "Gulfway", "Desert Shield", "Suncoast", "Blue Heron", "Cardinal", "Dogwood", "Evergreen", "Foxtail", "Goldfinch", "Hickory", "Indian Paintbrush", "Jackrabbit", "Kingfisher", "Longhorn", "Mockingbird", "Nighthawk", "Ocelot", "Pelican", "Quail Run", "Roadrunner", "Sandhill", "Thrasher", "Upland", "Vulcan", "Wolfberry", "Yucca", "Zinnia", "Anvil", "Beacon", "Compass", "Dynamo", "Ensign", "Forge", "Gantry", "Helix", "Ingot", "Junction", "Keel", "Lantern", "Monarch", "Nexus", "Obelisk", "Pinnacle", "Quadrant", "Rampart", "Sentinel", "Trident", "Uplink", "Vanguard", "Waypoint", "Apex", "Bastion", "Cornerstone"];
