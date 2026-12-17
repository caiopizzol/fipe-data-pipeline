export interface ReferenceMonth {
  month: number;
  year: number;
}

export function parseReferenceMonth(mes: string): ReferenceMonth {
  const months: Record<string, number> = {
    janeiro: 1,
    fevereiro: 2,
    março: 3,
    abril: 4,
    maio: 5,
    junho: 6,
    julho: 7,
    agosto: 8,
    setembro: 9,
    outubro: 10,
    novembro: 11,
    dezembro: 12,
  };

  const [monthName, yearStr, extra] = mes.trim().toLowerCase().split("/");
  const month = monthName && months[monthName.trim()];
  if (
    typeof month !== "number" ||
    !yearStr ||
    !/^\d{4}$/.test(yearStr.trim()) ||
    extra !== undefined
  ) {
    throw new Error(`Invalid FIPE reference month: ${mes}`);
  }
  return { month, year: Number(yearStr) };
}
