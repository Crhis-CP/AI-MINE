// Two documents of one number, each of another ministry (TASK-1064): neither the name of the one nor whose it is may be
// told of the other; and one document whose ministry is written in two ways stays one. Every text is made up.
import assert from "node:assert/strict";
import test from "node:test";
import { sharedNumbers } from "../modules/policy/backend/core/shared-numbers.ts";
import { saidOfOthers, type Target } from "../modules/policy/backend/pipeline/interpretation/done-to-others.ts";

const SPEAKS = "SECRETARÍA DE MINERÍA";
const shared = (recital: string, repeals: string, citation = "Resolución N° 5/2020", authority: string | null = SPEAKS) =>
  sharedNumbers(`Que ${recital}\nEL SECRETARIO RESUELVE:\nARTÍCULO 1°.- Derógase ${repeals}.\nARTÍCULO 2°.- Comuníquese.`, authority)(citation);

test("a number is shared where its two mentions are of two bodies, however these are written", () => {
  for (const [recital, repeals, citation] of [
    ["por la Resolución SE N° 5/2020 se reguló el transporte.", "la Resolución SM N° 5/2020"],
    ["por la Resolución S.E. N° 5/2020 se reguló el transporte.", "la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA"],
    ["por la Resolución N° 5/2020 de la SECRETARÍA DE ENERGÍA se reguló el transporte.", "la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA"],
    ["por la Resolución N° 5 de fecha 15 de enero de 2020 de la entonces SECRETARÍA DE ENERGÍA se reguló.", "la Resolución N° 5/2020 de esta SECRETARÍA"],
    ["por la Resolución N° 5/2020, dictada por el ex MINISTERIO DE ENERGÍA, se reguló.", "la Resolución N° 5/2020 (SECRETARÍA DE MINERÍA)"],
    ["por la Resolución N° 5/2020 de fecha 15 de enero de 2020 de la AFIP se reguló el registro.", "la Resolución N° 5/2020 de la Secretaría de Minería"],
    ["por la Resolución N° 5/2020 (RESOL-2020-5-APN-SE#MDP) se reguló.", "la Resolución N° 5/2020 (RESOL-2020-5-APN-SM#MDP)"],
    ["por la Resolución N° 5/2020 y su modificatoria, ambas del MINISTERIO DE SALUD, se reguló.", "la Resolución N° 5/2020 de esta SECRETARÍA DE MINERÍA"],
    // The one that is ended without a word on whose it is, is of the body that speaks.
    ["por la Resolución N° 5/2020 del MINISTERIO DE AMBIENTE se reguló.", "la Resolución N° 5/2020"],
    ["por la Ley N° 5.063 de la Provincia de Jujuy se creó el régimen.", "la Ley N° 5.063 de la Provincia de Santa Cruz", "Ley N° 5.063"],
  ] as const)
    assert.ok(shared(recital, repeals, citation), `${recital} | ${repeals}`);
});

test("one document stays one, with its ministry in full, abbreviated, by its code or not named at all", () => {
  for (const [recital, repeals, citation] of [
    ["por la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA se aprobó el registro.", "la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA"],
    ["por la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA del MINISTERIO DE ECONOMÍA se aprobó.", "la Resolución SM N° 5/2020"],
    ["por la Resolución N° 5/2020 de la ex SECRETARÍA DE POLÍTICA MINERA se aprobó.", "la Resolución SPM N° 5/2020"],
    ["por la Resolución N° 5/2020 del MINISTERIO DE ECONOMÍA (RESOL-2020-5-APN-MEC) se aprobó.", "la Resolución N° 5/2020 del Ministerio de Economía"],
    ["por la Resolución N° 5/2020 del Ente Nacional Regulador del Gas (ENARGAS). Que corresponde derogarla.", "la Resolución ENARGAS N° 5/2020"],
    ["por la Resolución N° 5/2020 se aprobó el registro.", "la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA"],
    ["por la Resolución N° 5/2020 de la Autoridad de Aplicación se aprobó.", "la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA"],
    ["por la Ley N° 24.196 de Inversiones Mineras se creó el régimen.", "el artículo 5° de la Ley N° 24.196 del MINISTERIO", "Ley N° 24.196"],
    // Another number, or another year, is another document.
    ["por las Resoluciones Nros. 5/2020 de la SECRETARÍA DE MINERÍA y 7/2020 de la SECRETARÍA DE ENERGÍA se aprobó.", "la Resolución N° 5/2020"],
    ["por la Resolución N° 5/2019 de la SECRETARÍA DE ENERGÍA se reguló.", "la Resolución N° 5/2020 de la SECRETARÍA DE MINERÍA"],
  ] as const)
    assert.ok(!shared(recital, repeals, citation), `${recital} | ${repeals}`);
  assert.ok(
    !shared("por la Resolución N° 5/2020 del MINISTERIO DE AMBIENTE se reguló.", "la Resolución N° 5/2020", undefined, null),
    "nobody knows who speaks",
  );
});

test("of a number that two bodies share, no repeal is told together with whose it is", () => {
  const targets: Target[] = [{ relation: "repeals", citation: "Resolución N° 5/2020", clauses: null }];
  for (const text of [
    "能源秘书处第5/2020号决议废止",
    "废止能源秘书处的第5/2020号决议",
    "废止由能源秘书处发布的第5/2020号决议",
    "废止能源秘书处2020年发布的第5/2020号决议",
    "第5/2020号能源部决议不再适用",
    "第5/2020号决议（能源秘书处）作废",
    "AFIP第5/2020号决议废止",
  ]) {
    assert.notEqual(
      saidOfOthers(text, targets, () => true),
      null,
      text,
    );
    assert.equal(saidOfOthers(text, targets), null, `${text}: the only one of its number`);
  }
  for (const text of [
    "第5/2020号决议废止",
    "废止第5/2020号决议的全部内容",
    "第5/2020号决议（矿业登记）废止",
    "按能源秘书处第5/2020号决议交过报告的，不用重交",
    "第5/2020号决议废止，报告改交能源秘书处",
  ])
    assert.equal(
      saidOfOthers(text, targets, () => true),
      null,
      text,
    );
});
