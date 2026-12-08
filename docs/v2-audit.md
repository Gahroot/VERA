# v2 audit (in-process, VERA_STORE=v2, scripts/audit-v2.ts) — before porting

```
store load 427 ms
GET /api/dataset 3664ms :: 200 variant="base" asOf="2026-12-04" company="Halvorsen Pike Realty Partners (synthetic)" variants=[4]
GET /api/sources 25ms :: 200 variant="base" asOf="2026-12-04" company="Halvorsen Pike Realty Partners (synthetic)" synthetic=true generatedBy="data/v2/generator/generate.ts" loadedAt="2026-12-04T20:25:57.269Z" systems=[3]
GET /api/records/properties 8ms :: 200 asOf="2026-12-04" variant="base" properties=[162] evidence=[316]
GET /api/records/tenants 288ms :: 200 asOf="2026-12-04" variant="base" tenants=[1494] evidence=[0]
GET /api/records/leases 13ms :: 200 asOf="2026-12-04" variant="base" leases=[2128] evidence=[2128]
GET /api/records/loans 20ms :: 200 asOf="2026-12-04" variant="base" loans=[80] evidence=[1074]
GET /api/records/documents 11ms :: 200 asOf="2026-12-04" variant="base" types=[21] documents=[3453]
GET /api/dashboard?tab=overview 216ms :: 200 kpis=Checks run:5, Material issues:758, To watch:6, Loans maturing:20, Balance maturing:0.00, Floating:11, Aging reports found:0 results=partial:758 things need your attention today | partial:20 loans ($0) mature by 2027-12-04; 5 source conflicts | unavai
GET /api/dashboard?tab=leasing 175ms :: 200 kpis= results=partial:Occupancy and rollover notes=[]
GET /api/dashboard?tab=receivables 1ms :: 200 kpis=Aging reports found:0, Aging reports found:0 results=unavailable:No receivables aging report in the data | unavailable:No receivables aging report in the data notes=[]
GET /api/dashboard?tab=debt 31ms :: 200 kpis=Loans maturing:20, Balance maturing:0.00, Floating:11, Occupancy drop:0, Rate rise (bps):0, Covenant breaches:0 results=partial:20 loans ($0) mature by 2027-12-04; 5 source conflicts | partial:Occupancy −0%, rates +0 bps: 0 of 0 loans below covenant not
GET /api/dashboard?tab=expenses 4ms :: 200 kpis=Material deviations:0, Rent roll base rent:0.00, GL billed:0.00, Difference:0.00 results=partial:0 material expense deviation(s) in 0 | partial:Rent roll and GL agree for Dec 2026 notes=[]
GET /api/review 487ms :: 200 counts={"total":765,"material":758,"watch":6,"info":1} {"variant":"base","asOf":"2026-12-04","company":"Halvorsen Pike Realty Partners (synthetic)","counts":{"total":765,"material":758,"watch":6,"info":1},"areas":[{"key":"debt","label":"Debt maturities","
POST /api/tools/describe_capabilities 4ms :: 200 cov=complete claims=2 visuals=1 ev=0 :: VERA reads the company's accounting, project tracker and document library
POST /api/tools/portfolio_briefing 181ms :: 200 cov=partial claims=299 visuals=5 ev=2111 :: 758 things need your attention today
POST /api/tools/portfolio_risks 431ms :: 200 cov=partial claims=320 visuals=5 ev=2115 :: 10 of 765 risks ranked, 10 material; Priya Natarajan owns the most
POST /api/tools/property_exposure 4ms :: 200 cov=unavailable claims=1 visuals=2 ev=162 :: No property matches “”
POST /api/tools/tenant_exposure 2ms :: 200 cov=unavailable claims=1 visuals=2 ev=0 :: No tenant matches “”
POST /api/tools/debt_maturities 14ms :: 200 cov=partial claims=104 visuals=4 ev=1074 :: 20 loans ($0) mature by 2027-12-04; 5 source conflicts
POST /api/tools/cross_system_check 2ms :: 200 cov=unavailable claims=1 visuals=2 ev=0 :: Nothing matches “”
POST /api/tools/scenario_analysis 17ms :: 200 cov=partial claims=239 visuals=6 ev=1074 :: Occupancy −0%, rates +0 bps: 0 of 0 loans below covenant
POST /api/tools/receivables_aging 0ms :: 200 cov=unavailable claims=1 visuals=3 ev=0 :: No receivables aging report in the data
POST /api/tools/reconcile_rent_roll_to_gl 2ms :: 200 cov=partial claims=4 visuals=4 ev=162 :: Rent roll and GL agree for Dec 2026
POST /api/tools/leasing_occupancy 159ms :: 200 cov=partial claims=186 visuals=4 ev=875 :: Occupancy and rollover
POST /api/tools/cost_anomalies 1ms :: 200 cov=partial claims=1 visuals=4 ev=0 :: 0 material expense deviation(s) in 0
POST /api/tools/find_records 19ms :: 200 cov=complete claims=4 visuals=3 ev=0 :: Nothing found for “”
```
