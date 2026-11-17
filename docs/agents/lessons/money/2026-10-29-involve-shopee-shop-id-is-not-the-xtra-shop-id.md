# Involve Shopee shop id is not the Xtra shop id

- Lesson: On measured Shopee conversions, `adv_sub5` is shop id, then shop type, then attribution, `adv_sub3` is a category, and `adv_sub4` is a constant.
- Why: `involve_shops.shopId` is Involve's own id, not Shopee's, and none of the Thai Xtra ids matched the shops members bought from. Never join conversions to Xtra shops by `involve_shop_id`.
- Source: #2835
