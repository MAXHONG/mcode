// node-forge 没有自带类型，也没有安装 @types/node-forge；这里只声明 company-sites.ts 用到的部分。
declare module "node-forge" {
  interface ForgeKeyPair {
    publicKey: object;
    privateKey: object;
  }
  interface ForgeCertificate {
    publicKey: object;
    serialNumber: string;
    validity: { notBefore: Date; notAfter: Date };
    setSubject(attributes: { name: string; value: string }[]): void;
    setIssuer(attributes: { name: string; value: string }[]): void;
    setExtensions(extensions: { name: string; [option: string]: unknown }[]): void;
    sign(key: object, digest: object): void;
  }
  const forge: {
    pki: {
      rsa: { generateKeyPair(bits: number): ForgeKeyPair };
      createCertificate(): ForgeCertificate;
      certificateToPem(certificate: ForgeCertificate): string;
      privateKeyToPem(key: object): string;
    };
    md: { sha256: { create(): object } };
  };
  export default forge;
}
