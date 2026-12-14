import { describe, expect, it } from 'vitest';
import { inferModelFormulaType } from './modelFormulaType';

const columns = [
  { id: 'quantity', name: 'Quantity', kind: 'manual' as const, type: 'int' as const },
  { id: 'price', name: 'Price', kind: 'manual' as const, type: 'float' as const },
  { id: 'total', name: 'Total', kind: 'calculated' as const, type: 'float' as const, formula: '=@Quantity[1]*@Price[1]' },
];

describe('model formula type inference', () => {
  it('infers literals, property expressions, and dependent calculated properties', () => {
    expect(inferModelFormulaType('=1', columns)).toBe('int');
    expect(inferModelFormulaType('=1.5', columns)).toBe('float');
    expect(inferModelFormulaType('=@Quantity[1]+1', columns)).toBe('int');
    expect(inferModelFormulaType('=@Total[1]', columns)).toBe('float');
    expect(inferModelFormulaType('=@Quantity[1]>1', columns)).toBe('boolean');
  });

  it('leaves unknown, cross-sheet, and cyclic expressions untyped', () => {
    const cyclic = [...columns, { id: 'cycle', name: 'Cycle', kind: 'calculated' as const, type: 'float' as const, formula: '=@Cycle[1]' }];

    expect(inferModelFormulaType('=@Missing[1]', columns)).toBeUndefined();
    expect(inferModelFormulaType('=@Other!A[1]', columns)).toBeUndefined();
    expect(inferModelFormulaType('=@Cycle[1]', cyclic)).toBeUndefined();
  });

  it('infers grouped, unary, and mixed numeric expressions without treating text as numbers', () => {
    expect(inferModelFormulaType('=(1)', columns)).toBe('int');
    expect(inferModelFormulaType('=-1.5', columns)).toBe('float');
    expect(inferModelFormulaType('=1/2', columns)).toBe('float');
    expect(inferModelFormulaType('=1+2.5', columns)).toBe('float');
    expect(inferModelFormulaType('="hello"', columns)).toBe('string');
    expect(inferModelFormulaType('="hello"+1', columns)).toBeUndefined();
    expect(inferModelFormulaType('=-"hello"', columns)).toBeUndefined();
    expect(inferModelFormulaType('not a formula', columns)).toBeUndefined();
  });

  it('infers function results and reconciles IF branches', () => {
    expect(inferModelFormulaType('=AND(TRUE,FALSE)', columns)).toBe('boolean');
    expect(inferModelFormulaType('=COUNT(1)', columns)).toBe('int');
    expect(inferModelFormulaType('=AVERAGE(1,2)', columns)).toBe('float');
    expect(inferModelFormulaType('=SUM(1,2)', columns)).toBe('float');
    expect(inferModelFormulaType('=IF(TRUE,1,2)', columns)).toBe('int');
    expect(inferModelFormulaType('=IF(TRUE,1,2.5)', columns)).toBe('float');
    expect(inferModelFormulaType('=IF(TRUE,1,"text")', columns)).toBeUndefined();
    expect(inferModelFormulaType('=IF(TRUE,1)', columns)).toBeUndefined();
    expect(inferModelFormulaType('=UNKNOWN(1)', columns)).toBeUndefined();
  });

  it('infers everyday formula results and conservatively joins error branches', () => {
    expect(inferModelFormulaType('="a"+"b"', columns)).toBe('string');
    for (const name of ['CONCAT', 'LEFT', 'RIGHT', 'MID', 'TRIM', 'UPPER', 'LOWER']) {
      expect(inferModelFormulaType(`=${name}("x")`, columns)).toBe('string');
    }
    for (const name of ['ISERROR', 'ISBLANK', 'ISNUMBER', 'ISTEXT', 'ISLOGICAL']) {
      expect(inferModelFormulaType(`=${name}(1)`, columns)).toBe('boolean');
    }
    expect(inferModelFormulaType('=LEN("x")', columns)).toBe('int');
    expect(inferModelFormulaType('=INT(1.5)', columns)).toBe('int');
    expect(inferModelFormulaType('=MOD(3,2)', columns)).toBe('int');
    expect(inferModelFormulaType('=MOD(3.5,2)', columns)).toBe('float');
    expect(inferModelFormulaType('=POWER(2,3)', columns)).toBe('float');
    expect(inferModelFormulaType('=ROUND(1.5,-1)', columns)).toBe('int');
    expect(inferModelFormulaType('=ROUNDUP(1.5,0)', columns)).toBe('int');
    expect(inferModelFormulaType('=ROUNDDOWN(1.5,2)', columns)).toBe('float');
    expect(inferModelFormulaType('=ROUND(1.5,@Quantity[1])', columns)).toBe('float');
    expect(inferModelFormulaType('=IFERROR(1,2.5)', columns)).toBe('float');
    expect(inferModelFormulaType('=IFERROR("a","b")', columns)).toBe('string');
    expect(inferModelFormulaType('=IFERROR(1,"b")', columns)).toBeUndefined();
    expect(inferModelFormulaType('=IFERROR(1,UNKNOWN())', columns)).toBeUndefined();
  });

  it('infers integer rounding from integer operands or grouped nonpositive precision', () => {
    for (const name of ['ROUND', 'ROUNDUP', 'ROUNDDOWN']) {
      expect(inferModelFormulaType(`=${name}(2,2)`, columns)).toBe('int');
      expect(inferModelFormulaType(`=${name}(@Quantity[1],@Quantity[1])`, columns)).toBe('int');
      expect(inferModelFormulaType(`=${name}(1.5,(0))`, columns)).toBe('int');
      expect(inferModelFormulaType(`=${name}(1.5,-(1))`, columns)).toBe('int');
      expect(inferModelFormulaType(`=${name}(1.5,(2))`, columns)).toBe('float');
      expect(inferModelFormulaType(`=${name}(1.5,(-0.5))`, columns)).toBe('float');
      expect(inferModelFormulaType(`=${name}(1.5,@Quantity[1])`, columns)).toBe('float');
    }
  });

  it('infers local column references but not external or range references', () => {
    expect(inferModelFormulaType('=@A[1]', columns)).toBe('int');
    expect(inferModelFormulaType('=@B[1]', columns)).toBe('float');
    expect(inferModelFormulaType('=@Z[1]', columns)).toBeUndefined();
    expect(inferModelFormulaType('=@A[1]:B[2]', columns)).toBeUndefined();
  });
});

it('distinguishes signed integer precision from dynamic numeric expressions when inferring rounded types', () => {
  expect(inferModelFormulaType('=ROUND(42.7,+0)', columns)).toBe('int');
  expect(inferModelFormulaType('=ROUND(42.7,+2)', columns)).toBe('float');
  expect(inferModelFormulaType('=ROUND(42.7,-@Quantity[1])', columns)).toBe('float');
});

it('retains temporal property types through references and conditional expressions', () => {
  const temporal = [
    { id: 'd', name: 'Day', kind: 'manual' as const, type: 'date' as const },
    { id: 'dt', name: 'When', kind: 'manual' as const, type: 'datetime' as const },
    { id: 'copy', name: 'Copy', kind: 'calculated' as const, type: 'date' as const, formula: '=@Day[1]' },
  ];
  expect(inferModelFormulaType('=@Day[1]', temporal)).toBe('date');
  expect(inferModelFormulaType('=@When[1]', temporal)).toBe('datetime');
  expect(inferModelFormulaType('=@Copy[1]', temporal)).toBe('date');
  expect(inferModelFormulaType('=IF(TRUE,@Day[1],@When[1])', temporal)).toBeUndefined();
});
