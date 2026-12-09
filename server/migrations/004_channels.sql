-- 支付通道改为注册表（支付宝当面付直连 + Stripe Checkout，XorPay 移除，docs/decisions.md D16）：
-- payment_ref：通道的付款凭据（Stripe 的 PaymentIntent，退款要用；支付宝为空，退款用 trade_no 即 provider_ref）
-- redirect_url：跳转式通道（Stripe Checkout）的托管付款页地址，订单复用时要原样返回
ALTER TABLE orders ADD COLUMN payment_ref TEXT;
ALTER TABLE orders ADD COLUMN redirect_url TEXT;
