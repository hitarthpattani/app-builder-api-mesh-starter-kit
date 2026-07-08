/**
 * Response shapes for the k6 load-test queries.
 */

/** Response payload for the `helloWorld` Query. */
export interface HelloWorldResponse {
  data?: {
    helloWorld?: string;
  };
  errors?: Array<{ message: string }>;
}

/** Response payload for the Commerce passthrough `storeConfig` Query. */
export interface StoreConfigResponse {
  data?: {
    storeConfig?: {
      store_code?: string;
      store_name?: string;
      base_currency_code?: string;
      default_display_currency_code?: string;
    };
  };
  errors?: Array<{ message: string }>;
}
