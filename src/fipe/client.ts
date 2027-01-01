import { FipeUnavailableError } from "./errors.js";
import { env } from "../config.js";
import {
  brandsSchema,
  fipeErrorSchema,
  modelsResponseSchema,
  priceSchema,
  referenceTablesSchema,
  yearsSchema,
} from "./schemas.js";
import type { Brand, ModelsResponse, Price, PriceParams, ReferenceTable, Year } from "./types.js";
import { writeOutput } from "../output.js";

const BASE_URL = "https://veiculos.fipe.org.br/api/veiculos";
const VEHICLE_TYPE_CAR = 1;
const PRICE_ENDPOINT = "ConsultarValorComTodosParametros";
const NO_PRICE = Symbol("no price");

function retryAfterMs(value: string | null, fallback: number): number {
  if (!value) return fallback;
  const delay = /^\d+$/.test(value)
    ? Number(value) * 1000
    : value.endsWith(" GMT")
      ? Math.max(0, Date.parse(value) - Date.now())
      : NaN;
  return Number.isSafeInteger(delay) && delay <= 2_147_483_647 ? delay : fallback;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class FipeClient {
  private lastRequestTime = 0;
  private currentThrottleMs = env.RATE_LIMIT_MS;
  private successCount = 0;

  private async throttle(): Promise<void> {
    const now = Date.now();
    const elapsed = now - this.lastRequestTime;
    if (elapsed < this.currentThrottleMs) {
      await sleep(this.currentThrottleMs - elapsed);
    }
    this.lastRequestTime = Date.now();
  }

  private calculateBackoff(attempt: number, is429 = false): number {
    const baseDelay = is429 ? 5000 : 1000;
    return baseDelay * 2 ** attempt;
  }

  private increaseThrottle(): void {
    const newThrottle = Math.min(this.currentThrottleMs * 2, env.MAX_THROTTLE_MS);
    if (newThrottle !== this.currentThrottleMs) {
      writeOutput(
        `Rate limited: increasing throttle from ${this.currentThrottleMs}ms to ${newThrottle}ms`,
      );
      this.currentThrottleMs = newThrottle;
    }
    this.successCount = 0;
  }

  private recordSuccess(): void {
    this.successCount++;
    if (this.successCount >= 10 && this.currentThrottleMs > env.RATE_LIMIT_MS) {
      const newThrottle = Math.max(Math.floor(this.currentThrottleMs * 0.75), env.RATE_LIMIT_MS);
      if (newThrottle !== this.currentThrottleMs) {
        writeOutput(
          `Throttle recovery: decreasing from ${this.currentThrottleMs}ms to ${newThrottle}ms`,
        );
        this.currentThrottleMs = newThrottle;
      }
      this.successCount = 0;
    }
  }

  private async request(
    endpoint: string,
    body: Record<string, unknown>,
    retries = env.MAX_RETRIES,
    attempt = 0,
  ): Promise<unknown> {
    await this.throttle();

    let response: Response;
    let text = "";
    try {
      response = await fetch(`${BASE_URL}/${endpoint}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        ...(env.FIPE_PROXY ? { proxy: env.FIPE_PROXY } : {}),
      });
      if (response.ok) text = await response.text();
    } catch (error) {
      if (retries > 0) {
        const waitTime = this.calculateBackoff(attempt);
        writeOutput(
          `Network error (${error instanceof Error ? error.message : String(error)}), waiting ${waitTime}ms before retry (${retries} retries left)`,
        );
        await sleep(waitTime);
        return this.request(endpoint, body, retries - 1, attempt + 1);
      }
      throw new FipeUnavailableError(error instanceof Error ? error.message : String(error));
    }

    if (!response.ok) {
      const limited = response.status === 429;
      if (limited) this.increaseThrottle();
      if (retries > 0) {
        const backoff = this.calculateBackoff(attempt, limited);
        const waitTime =
          limited || response.status === 503
            ? retryAfterMs(response.headers.get("Retry-After"), backoff)
            : backoff;
        writeOutput(
          `HTTP ${response.status}, waiting ${waitTime}ms before retry (${retries} retries left)`,
        );
        await sleep(waitTime);
        return this.request(endpoint, body, retries - 1, attempt + 1);
      }
      const reason = `HTTP ${response.status}: ${response.statusText}`;
      if (limited || response.status === 403) throw new FipeUnavailableError(reason);
      throw new Error(reason);
    }

    const data: unknown = JSON.parse(text);

    const errorResult = fipeErrorSchema.safeParse(data);
    if (errorResult.success) {
      if (endpoint === PRICE_ENDPOINT && errorResult.data.erro === "nadaencontrado") {
        this.recordSuccess();
        return NO_PRICE;
      }
      throw new Error(`FIPE error: ${errorResult.data.erro}`);
    }

    this.recordSuccess();
    return data;
  }

  async getReferenceTables(): Promise<ReferenceTable[]> {
    const data = await this.request("ConsultarTabelaDeReferencia", {});
    return referenceTablesSchema.parse(data);
  }

  async getBrands(referenceCode: number): Promise<Brand[]> {
    const data = await this.request("ConsultarMarcas", {
      codigoTipoVeiculo: VEHICLE_TYPE_CAR,
      codigoTabelaReferencia: referenceCode,
    });
    return brandsSchema.parse(data);
  }

  async getModels(referenceCode: number, brandCode: string): Promise<ModelsResponse> {
    const data = await this.request("ConsultarModelos", {
      codigoTipoVeiculo: VEHICLE_TYPE_CAR,
      codigoTabelaReferencia: referenceCode,
      codigoMarca: brandCode,
    });
    return modelsResponseSchema.parse(data);
  }

  async getYears(referenceCode: number, brandCode: string, modelCode: string): Promise<Year[]> {
    const data = await this.request("ConsultarAnoModelo", {
      codigoTipoVeiculo: VEHICLE_TYPE_CAR,
      codigoTabelaReferencia: referenceCode,
      codigoMarca: brandCode,
      codigoModelo: modelCode,
    });
    return yearsSchema.parse(data);
  }

  async getPrice(params: PriceParams): Promise<Price | null> {
    const data = await this.request(PRICE_ENDPOINT, {
      codigoTipoVeiculo: VEHICLE_TYPE_CAR,
      codigoTabelaReferencia: params.referenceCode,
      codigoMarca: params.brandCode,
      codigoModelo: params.modelCode,
      anoModelo: params.year,
      codigoTipoCombustivel: params.fuelCode,
      tipoConsulta: "tradicional",
    });
    return data === NO_PRICE ? null : priceSchema.parse(data);
  }
}

export const fipeClient = new FipeClient();
