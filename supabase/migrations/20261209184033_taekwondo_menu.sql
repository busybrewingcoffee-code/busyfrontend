-- International Taekwondo Tournament menu. Data only: the event model from
-- hop_event (menu_items.event, create_event_order, per-event ticket_no) needs no
-- schema change. Options: Hot/Iced = temperature; Regular/Diet Coke = variant
-- (served iced); '' = add-on line (goes under the drink above it).
insert into public.menu_items(id,event,name,category,description,art,price_paise,options,syrup,sort_order) values
(200,'taekwondo','Americano','Classic','Espresso & water, clean and bold.','americano',22900,ARRAY['Hot','Iced'],false,200),
(201,'taekwondo','Latte','Classic','Espresso & silky milk.','latte',22900,ARRAY['Hot','Iced'],false,201),
(202,'taekwondo','OG Cold Coffee','Classic','The familiar favourite, blended cold.','og-cold',22900,ARRAY['Iced'],false,202),
(203,'taekwondo','Cappuccino','Classic','Espresso under a soft milk foam.','cappuccino',22900,ARRAY['Hot','Iced'],false,203),
(204,'taekwondo','Mocha','Classic','Espresso, milk & chocolate.','mocha',22900,ARRAY['Hot','Iced'],false,204),
(210,'taekwondo','Tiramisu Latte','Signature','Espresso, milk, tiramisu syrup & cold foam.','tiramisu',23900,ARRAY['Hot','Iced'],false,210),
(211,'taekwondo','Spanish Latte','Signature','Espresso, milk & condensed milk.','spanish',23900,ARRAY['Hot','Iced'],false,211),
(212,'taekwondo','Popcorn Latte','Signature','Espresso, milk, popcorn syrup & cold foam.','popcorn',23900,ARRAY['Hot','Iced'],false,212),
(213,'taekwondo','Fridge Cigarette','Signature','Espresso, coke & vanilla cold foam.','fridge-cigarette',23900,ARRAY['Regular Coke','Diet Coke'],false,213),
(214,'taekwondo','Classic Mont Blanc','Signature','Cold brew, orange juice & vanilla cold foam.','mont-blanc',23900,ARRAY['Iced'],false,214),
(215,'taekwondo','Cinnamon Bun Latte','Signature','Espresso, milk, cinnamon & vanilla cold foam.','cinnamon-latte',23900,ARRAY['Hot','Iced'],false,215),
(216,'taekwondo','Cookie Butter Latte','Signature','Espresso, milk & Biscoff cold foam.','biscoff-latte',23900,ARRAY['Hot','Iced'],false,216),
(220,'taekwondo','Classic Hot Chocolate','Hot Chocolate','Served piping hot.','hot-chocolate',19900,ARRAY['Hot'],false,220),
(230,'taekwondo','Classic Matcha Latte','Matcha','Matcha & milk.','matcha',28900,ARRAY['Hot','Iced'],false,230),
(231,'taekwondo','Cookie Butter Matcha','Matcha','Matcha, milk & Biscoff cold foam.','biscoff-matcha',28900,ARRAY['Hot','Iced'],false,231),
(232,'taekwondo','Strawberry Matcha','Matcha','Matcha, milk & strawberry syrup.','strawberry-matcha',28900,ARRAY['Hot','Iced'],false,232),
(233,'taekwondo','Cinnamon Bun Matcha','Matcha','Matcha, milk, cinnamon & vanilla cold foam.','cinnamon-matcha',28900,ARRAY['Hot','Iced'],false,233),
(240,'taekwondo','Orange Sunset','Mocktails','Cranberry, soda/Sprite, lime & orange.','orange-sunset',19900,ARRAY['Iced'],false,240),
(241,'taekwondo','Virgin Mojito','Mocktails','Mojito syrup, soda, mint & lime.','virgin-mojito',19900,ARRAY['Iced'],false,241),
(242,'taekwondo','Strawberry Lemonade','Mocktails','Strawberry, soda, mint & lime.','strawberry-lemonade',19900,ARRAY['Iced'],false,242),
(243,'taekwondo','Masala Coke','Mocktails','Coke, chaat masala, lime, mint & pink salt.','masala-coke',19900,ARRAY['Regular Coke','Diet Coke'],false,243),
(250,'taekwondo','Protein Scoop','Add-ons','Protein for the drink above.','addon-protein',9900,ARRAY[''],false,250),
(251,'taekwondo','Espresso Shot','Add-ons','Extra shot for the drink above.','addon-shot',5000,ARRAY[''],false,251),
(252,'taekwondo','Hazelnut','Add-ons','Syrup for the drink above.','addon-hazelnut',4000,ARRAY[''],false,252),
(253,'taekwondo','Tiramisu','Add-ons','Syrup for the drink above.','addon-tiramisu',4000,ARRAY[''],false,253),
(254,'taekwondo','Salted Caramel','Add-ons','Syrup for the drink above.','addon-caramel',4000,ARRAY[''],false,254),
(255,'taekwondo','Popcorn','Add-ons','Syrup for the drink above.','addon-popcorn',4000,ARRAY[''],false,255),
(256,'taekwondo','Vanilla','Add-ons','Syrup for the drink above.','addon-vanilla',4000,ARRAY[''],false,256);
