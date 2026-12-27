const incomeRates = 'https://www.gov.uk/government/publications/rates-and-allowances-income-tax/income-tax-rates-and-allowances-current-and-past';
const personalAllowance = incomeRates + '#personal-allowances';
const taxBands = incomeRates + '#england-northern-ireland-and-wales';
const savingsAllowance = 'https://www.gov.uk/apply-tax-free-interest-on-savings/how-much-is-tax-free';
const dividendRates = 'https://www.gov.uk/tax-on-dividends';
const pensionRates = 'https://www.gov.uk/tax-on-your-private-pension/annual-allowance';
const taperedPension = 'https://www.gov.uk/guidance/pension-schemes-work-out-your-tapered-annual-allowance';
const gainsRates = 'https://www.gov.uk/capital-gains-tax/rates';

const input = (row: number) => `@'Tax inputs'!Amount[${row}]`;
const param = (row: number) => `@'Tax parameters 2026-27'!Value[${row}]`;
const income = (row: number) => `@'Income and allowances'!Amount[${row}]`;
const pension = (row: number) => `@'Pension annual allowance'!Amount[${row}]`;
const taxable = (row: number) => `@'Taxable income'!Amount[${row}]`;
const due = (row: number) => `@'Tax by band'!'Tax due'[${row}]`;

function bandAmounts(start: string, end: string, row: number, rates: [number, number, number]): string[] {
  return [
    `=MAX(0,MIN(${end},${income(6)})-(${start}))`,
    `=MAX(0,MIN(${end},${income(7)})-MAX(${start},${income(6)}))`,
    `=MAX(0,(${end})-MAX(${start},${income(7)}))`,
    `=@Basic[${row}]*${param(rates[0])}+@Higher[${row}]*${param(rates[1])}+@Additional[${row}]*${param(rates[2])}`,
  ];
}

const ordinaryRates: [number, number, number] = [5, 6, 7];

export const UK_TAX_DEMO_DATA = [
  { name: 'UK Self Assessment 2026/27', rows: [
    ['Total tax liability', `=${due(5)}+${due(6)}`, 'Income Tax plus Capital Gains Tax.'],
    ['Less: tax already paid', `=SUM(${input(4)},${input(5)})`, 'PAYE plus tax withheld on savings.'],
    ['Less: scheme pays / other credits', `=SUM(${input(12)},${input(13)})`, 'Payments on account and Scheme Pays.'],
    ['Tax balance', '=@Amount[1]-@Amount[2]-@Amount[3]', 'Positive = payable; negative = refund.'],
    ['Input check', `=IF(${input(8)}>${input(7)},"Check pension inputs",IF(${income(2)}>${input(1)},"Check earnings limit",IF(AND(${input(1)}<${income(5)},${input(2)}+${input(3)}>0),"Review PA allocation","OK")))`, 'Review flagged inputs and allowance allocation.'],
    ['Tax year', '2026/27', '6 Apr 2026 to 5 Apr 2027 · England, Wales, Northern Ireland.'],
    ['Scope', '', 'PAYE, UK interest/dividends, ordinary CGT and DC pensions only.'],
    ['Not covered', '', 'MPAA, Scotland, foreign income, special CGT reliefs, other charges.'],
    ['Important', '', 'Estimate only. Review against HMRC rules before filing.'],
    ['How to use', '', 'Enter GBP amounts in green Tax inputs cells; review rates.'],
  ] },
  { name: 'Tax inputs', rows: [
    ['Taxable employment / non-savings income', '0', 'Taxable pay after pre-tax deductions, before Income Tax.'],
    ['Total savings interest (gross)', '0', 'Gross interest, including taxed and untaxed amounts.'],
    ['Taxable UK dividends', '0', 'Exclude ISA/pension income and PAYE dividend equivalents.'],
    ['Income tax already paid (PAYE)', '0', 'Actual PAYE tax paid.'],
    ['Tax withheld on interest', '0', 'From bank or platform tax vouchers.'],
    ['Personal SIPP payments (net)', '0', 'Your actual net payment; exclude provider relief.'],
    ['Workplace pension input (total)', '0', 'Employer + pre-tax contributions; use pension statement.'],
    ['Of which: salary sacrifice', '0', 'Already included in workplace input; do not add twice.'],
    ['Available pension carry-forward', '0', 'Unused allowance from prior 3 years, after use/expiry.'],
    ['Gift Aid donations (net)', '0', 'Eligible net payments; exclude Payroll Giving.'],
    ['Capital gains (net before allowance)', '0', 'After allowable losses, before annual exemption.'],
    ['Payments on account / other credits', '0', 'Payments credited for this tax year.'],
    ['Annual allowance tax paid by scheme', '0', 'Scheme Pays amount, if arranged.'],
  ] },
  { name: 'Tax parameters 2026-27', rows: [
    ['Personal allowance', '12570', personalAllowance],
    ['Personal allowance taper threshold', '100000', personalAllowance],
    ['Basic rate taxable limit', '37700', taxBands],
    ['Higher rate taxable limit', '125140', taxBands],
    ['Basic tax / SIPP relief', '0.2', taxBands],
    ['Higher tax rate', '0.4', taxBands],
    ['Additional tax rate', '0.45', taxBands],
    ['Savings starting-rate limit', '5000', savingsAllowance],
    ['Basic-rate savings allowance', '1000', savingsAllowance],
    ['Higher-rate savings allowance', '500', savingsAllowance],
    ['Dividend allowance', '500', dividendRates],
    ['Dividend basic rate', '0.1075', dividendRates],
    ['Dividend higher rate', '0.3575', dividendRates],
    ['Dividend additional rate', '0.3935', dividendRates],
    ['Standard pension annual allowance', '60000', pensionRates],
    ['Minimum tapered allowance', '10000', taperedPension],
    ['Pension threshold income limit', '200000', taperedPension],
    ['Pension adjusted income limit', '260000', taperedPension],
    ['CGT annual exempt amount', '3000', gainsRates],
    ['CGT basic rate', '0.18', gainsRates],
    ['CGT higher rate', '0.24', gainsRates],
    ['Pension carry-forward guidance', '', 'https://www.gov.uk/guidance/check-if-you-have-unused-annual-allowances-on-your-pension-savings'],
    ['Gift Aid guidance', '', 'https://www.gov.uk/donating-to-charity/gift-aid'],
  ] },
  { name: 'Income and allowances', rows: [
    ['Total income', `=SUM(${input(1)},${input(2)},${input(3)})`, 'Employment + interest + dividends.'],
    ['Gross SIPP contributions', `=${input(6)}/(1-${param(5)})`, 'Net SIPP grossed up for provider relief.'],
    ['Gross Gift Aid', `=${input(10)}/(1-${param(5)})`, 'Gross Gift Aid extends tax bands.'],
    ['Adjusted net income', '=MAX(0,@Amount[1]-@Amount[2]-@Amount[3])', 'Used for personal allowance taper.'],
    ['Personal allowance', `=MAX(0,${param(1)}-MAX(0,(@Amount[4]-${param(2)})/2))`, 'Reduced by £1 per £2 above threshold.'],
    ['Extended basic rate limit', `=${param(3)}+@Amount[2]+@Amount[3]`, 'Includes gross SIPP and Gift Aid.'],
    ['Extended higher rate limit', `=${param(4)}+@Amount[2]+@Amount[3]`, 'Includes gross SIPP and Gift Aid.'],
  ] },
  { name: 'Pension annual allowance', rows: [
    ['Pension threshold income', `=${income(1)}-${income(2)}+${input(8)}`, 'Gross SIPP deducted; salary sacrifice added back.'],
    ['Pension adjusted income', `=${income(1)}+${input(7)}`, 'Adds total pre-tax workplace pension input.'],
    ['Tapered annual allowance', `=IF(AND(@Amount[1]>${param(17)},@Amount[2]>${param(18)}),MAX(${param(16)},${param(15)}-(@Amount[2]-${param(18)})/2),${param(15)})`, 'Both income limits exceeded: £1 per £2 reduction.'],
    ['Total available pension allowance', `=@Amount[3]+${input(9)}`, 'Current tapered allowance + available carry-forward.'],
    ['Total pension input', `=${input(7)}+${income(2)}`, 'Workplace input + gross SIPP.'],
    ['Pension excess (SA101 box 10)', '=MAX(0,@Amount[5]-@Amount[4])', 'Excess subject to annual allowance charge.'],
  ] },
  { name: 'Taxable income', rows: [
    ['Employment income after allowance', `=MAX(0,${input(1)}-${income(5)})`, 'Assumes employment-first allowance allocation.'],
    ['Savings after personal allowance', `=MAX(0,${input(2)}-MAX(0,${income(5)}-${input(1)}))`, 'Remaining personal allowance applied to savings.'],
    ['Dividends after personal allowance', `=MAX(0,${input(3)}-MAX(0,${income(5)}-${input(1)}-${input(2)}))`, 'Remaining personal allowance applied to dividends.'],
    ['Total taxable income', '=SUM(@Amount[1],@Amount[2],@Amount[3])', 'Before annual allowance charge.'],
    ['Savings taxed at 0%', `=MIN(@Amount[2],MAX(0,${param(8)}-@Amount[1])+IF(@Amount[4]<=${income(6)},${param(9)},IF(@Amount[4]<=${income(7)},${param(10)},0)))`, 'Starting-rate band + personal savings allowance.'],
    ['Dividends taxed at 0%', `=MIN(@Amount[3],${param(11)})`, 'Dividend allowance.'],
    ['Taxable capital gains', `=MAX(0,${input(11)}-${param(19)})`, 'Net gains less annual exemption.'],
  ] },
  { name: 'Tax by band', rows: [
    ['Employment / non-savings', ...bandAmounts('0', taxable(1), 1, ordinaryRates)],
    ['Savings interest', ...bandAmounts(`${taxable(1)}+${taxable(5)}`, `${taxable(1)}+${taxable(2)}`, 2, ordinaryRates)],
    ['Dividends', ...bandAmounts(`${taxable(1)}+${taxable(2)}+${taxable(6)}`, taxable(4), 3, [12, 13, 14])],
    ['Pension annual allowance excess', ...bandAmounts(taxable(4), `${taxable(4)}+${pension(6)}`, 4, ordinaryRates)],
    ['Income Tax incl. pension charge', '', '', '', "=SUM(@'Tax due'[1],@'Tax due'[2],@'Tax due'[3],@'Tax due'[4])"],
    ['Capital Gains Tax', `=MIN(${taxable(7)},MAX(0,${income(6)}-${taxable(4)}))`, `=MAX(0,${taxable(7)}-@Basic[6])`, '', `=@Basic[6]*${param(20)}+@Higher[6]*${param(21)}`],
  ] },
] as const;
